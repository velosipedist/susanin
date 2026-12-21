import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { FIELD_KEYS } from '@susanin/shared';
import { openDatabase } from '../src/db';
import { accounts, fieldStates, sections, topicFields, topics } from '../src/db/schema';
import { writeTopicFieldStates } from '../src/store/field-states';
import { provisionFixtureContent, tempDir } from './cli-helpers';

const LEGACY_MIGRATIONS = [
	'0000_cynical_george_stacy',
	'0001_goofy_miracleman',
	'0002_cuddly_legion',
	'0003_low_spirit'
] as const;

function freshDatabase() {
	const handle = openDatabase(':memory:');
	provisionFixtureContent(handle.db);
	return handle;
}

/** Builds a database at the last pre-Group-removal migration with live legacy rows. */
function legacyDatabase(file: string): void {
	const sqlite = new Database(file);
	sqlite.pragma('foreign_keys = ON');
	for (const tag of LEGACY_MIGRATIONS) {
		const migration = readFileSync(
			fileURLToPath(new URL(`../drizzle/${tag}.sql`, import.meta.url)),
			'utf8'
		);
		for (const statement of migration.split('--> statement-breakpoint')) {
			if (statement.trim() !== '') sqlite.exec(statement);
		}
	}

	const journal = JSON.parse(
		readFileSync(fileURLToPath(new URL('../drizzle/meta/_journal.json', import.meta.url)), 'utf8')
	) as { entries: Array<{ tag: string; when: number }> };
	const legacyEntry = journal.entries.find((entry) => entry.tag === LEGACY_MIGRATIONS.at(-1));
	if (!legacyEntry) throw new Error('Missing legacy migration journal entry');

	sqlite.exec(`
		CREATE TABLE __drizzle_migrations (
			id SERIAL PRIMARY KEY,
			hash text NOT NULL,
			created_at numeric
		);
		INSERT INTO __drizzle_migrations (hash, created_at)
		VALUES ('legacy-migrations', ${legacyEntry.when});
		INSERT INTO groups (name) VALUES ('A'), ('C');
		INSERT INTO sections (number, name) VALUES (1, 'Legacy section');
		INSERT INTO group_sections (group_name, section_number) VALUES ('A', 1);
		INSERT INTO accounts (telegram_id, display_name, group_name, is_admin, created_at)
		VALUES (7001, 'Grouped admin', 'C', 1, 10), (7002, 'Ungrouped learner', NULL, 0, 20);
		INSERT INTO topics (section_number, position, name, side)
		VALUES (1, 1, 'Legacy topic', 'left');
		UPDATE topic_fields
		SET text = 'Legacy fact'
		WHERE key = 'what' AND topic_id = (SELECT id FROM topics WHERE name = 'Legacy topic');
		INSERT INTO field_states (account_id, topic_id, field_key, value, graded_at)
		SELECT a.id, t.id, 'what', 'learned', 30
		FROM accounts a, topics t
		WHERE a.telegram_id = 7002 AND t.name = 'Legacy topic';
	`);
	sqlite.close();
}

describe('the SQLite schema keeps the domain invariants', () => {
	it('creates exactly six fields for a new topic and refuses to lose one', () => {
		const { db, close } = freshDatabase();
		db.insert(sections).values({ number: 26, name: 'Test section' }).run();
		const topic = db
			.insert(topics)
			.values({ sectionNumber: 26, position: 1, name: 'Test topic' })
			.returning({ id: topics.id })
			.get();

		const fields = db
			.select()
			.from(topicFields)
			.where(eq(topicFields.topicId, topic!.id))
			.all();

		expect(fields.map((field) => field.key).sort()).toEqual([...FIELD_KEYS].sort());
		expect(fields.every((field) => field.text === '' && !field.notApplicable)).toBe(true);

		expect(() =>
			db
				.delete(topicFields)
				.where(eq(topicFields.topicId, topic!.id))
				.run()
		).toThrow(/exactly six fields/);

		db.delete(topics).where(eq(topics.id, topic!.id)).run();
		expect(db.select().from(topicFields).where(eq(topicFields.topicId, topic!.id)).all()).toEqual(
			[]
		);
		close();
	});

	it('refuses a field key outside the six and a verdict outside learned/unlearned', () => {
		const { db, close } = freshDatabase();
		db.insert(sections).values({ number: 26, name: 'Test section' }).run();
		const topic = db
			.insert(topics)
			.values({ sectionNumber: 26, position: 1, name: 'Test topic' })
			.returning({ id: topics.id })
			.get();
		const account = db
			.insert(accounts)
			.values({ telegramId: 9001, displayName: 'Test', createdAt: 0 })
			.returning({ id: accounts.id })
			.get();

		expect(() =>
			db
				.insert(topicFields)
				.values({ topicId: topic!.id, key: 'extra' })
				.run()
		).toThrow();

		expect(() =>
			db
				.insert(fieldStates)
				.values({
					accountId: account!.id,
					topicId: topic!.id,
					fieldKey: 'what',
					value: 'maybe',
					gradedAt: 0
				})
				.run()
		).toThrow();
		close();
	});

	it('has no Group tables or account group column', () => {
		const { db, close } = freshDatabase();
		const tables = db
			.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)
			.map((row) => row.name);
		expect(tables).not.toContain('groups');
		expect(tables).not.toContain('group_sections');

		const accountColumns = db
			.all<{ name: string }>(sql`PRAGMA table_info(accounts)`)
			.map((column) => column.name);
		expect(accountColumns).not.toContain('group_name');

		const accountForeignKeys = db
			.all<{ table: string }>(sql`PRAGMA foreign_key_list(accounts)`)
			.map((foreignKey) => foreignKey.table);
		expect(accountForeignKeys).not.toContain('groups');
		close();
	});

	it('drops the Group schema while preserving Accounts and Tour content', () => {
		const file = `${tempDir('susanin-legacy-schema-')}/legacy.db`;
		legacyDatabase(file);

		const { db, close } = openDatabase(file);
		try {
			const tables = db
				.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)
				.map((row) => row.name);
			expect(tables).not.toContain('groups');
			expect(tables).not.toContain('group_sections');

			const accountColumns = db
				.all<{ name: string }>(sql`PRAGMA table_info(accounts)`)
				.map((column) => column.name);
			expect(accountColumns).not.toContain('group_name');

			expect(db.select().from(accounts).orderBy(accounts.id).all()).toEqual([
				{
					id: 1,
					telegramId: 7001,
					displayName: 'Grouped admin',
					isAdmin: true,
					createdAt: 10
				},
				{
					id: 2,
					telegramId: 7002,
					displayName: 'Ungrouped learner',
					isAdmin: false,
					createdAt: 20
				}
			]);
			expect(db.select().from(sections).all()).toEqual([
				{ number: 1, name: 'Legacy section' }
			]);
			const topic = db.select().from(topics).get();
			expect(topic).toEqual({
				id: 1,
				sectionNumber: 1,
				position: 1,
				name: 'Legacy topic',
				side: 'left'
			});
			expect(
				db
					.select()
					.from(topicFields)
					.where(eq(topicFields.topicId, topic!.id))
					.orderBy(topicFields.key)
					.all()
			).toEqual(
				[...FIELD_KEYS]
					.sort()
					.map((key) => ({
						topicId: topic!.id,
						key,
						text: key === 'what' ? 'Legacy fact' : '',
						notApplicable: false
					}))
			);
			expect(db.select().from(fieldStates).all()).toEqual([
				{
					accountId: 2,
					topicId: topic!.id,
					fieldKey: 'what',
					value: 'learned',
					gradedAt: 30
				}
			]);
			expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
		} finally {
			close();
		}
	});

	it('writes a whole topic atomically and leaves the old verdicts on failure', async () => {
		const { db, close } = freshDatabase();
		const account = db
			.insert(accounts)
			.values({ telegramId: 9002, displayName: 'Test', createdAt: 0 })
			.returning({ id: accounts.id })
			.get();
		const topic = db.select().from(topics).where(eq(topics.sectionNumber, 1)).get();

		writeTopicFieldStates(db, {
			accountId: account!.id,
			topicId: topic!.id,
			gradedAt: 100,
			states: { what: 'learned', when: 'learned' }
		});

		expect(
			db
				.select()
				.from(fieldStates)
				.where(eq(fieldStates.accountId, account!.id))
				.all()
		).toHaveLength(2);

		expect(() =>
			writeTopicFieldStates(db, {
				accountId: account!.id,
				topicId: topic!.id,
				gradedAt: 200,
				states: { what: 'unlearned', bogus: 'learned' } as never
			})
		).toThrow();

		const states = db
			.select()
			.from(fieldStates)
			.where(eq(fieldStates.accountId, account!.id))
			.all();
		expect(states.map((state) => [state.fieldKey, state.value]).sort()).toEqual([
			['what', 'learned'],
			['when', 'learned']
		]);
		close();
	});
});
