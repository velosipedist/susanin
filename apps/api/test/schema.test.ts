import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { FIELD_KEYS } from '@susanin/shared';
import { openDatabase, type SusaninDatabase } from '../src/db';
import { accounts, fieldStates, sections, topicFields, topics, tours } from '../src/db/schema';
import { writeTopicFieldStates } from '../src/store/field-states';
import {
	columnNames,
	firstTourId,
	provisionFixtureContent,
	tableNames,
	tempDir
} from './cli-helpers';

const LEGACY_MIGRATIONS = [
	'0000_cynical_george_stacy',
	'0001_goofy_miracleman',
	'0002_cuddly_legion',
	'0003_low_spirit'
] as const;

const PRE_TOUR_MIGRATIONS = [...LEGACY_MIGRATIONS, '0004_material_catseye'] as const;
const DRIZZLE_DIR = fileURLToPath(new URL('../drizzle', import.meta.url));

function freshDatabase() {
	const handle = openDatabase(':memory:');
	provisionFixtureContent(handle.db);
	return handle;
}

/** Applies migration files through the last listed tag, in order. */
function applyMigrationFiles(sqlite: Database.Database, tags: readonly string[]): void {
	for (const tag of tags) {
		const migration = readFileSync(join(DRIZZLE_DIR, `${tag}.sql`), 'utf8');
		for (const statement of migration.split('--> statement-breakpoint')) {
			if (statement.trim() !== '') sqlite.exec(statement);
		}
	}
}

/** Reads the recorded timestamp of the last migration in a prefix. */
function lastMigrationWhen(tags: readonly string[]): number {
	const journal = JSON.parse(
		readFileSync(join(DRIZZLE_DIR, 'meta', '_journal.json'), 'utf8')
	) as { entries: Array<{ tag: string; when: number }> };
	const lastTag = tags.at(-1);
	const entry = journal.entries.find((candidate) => candidate.tag === lastTag);
	if (!entry) throw new Error(`Missing migration journal entry for ${lastTag}`);
	return entry.when;
}

/** Marks migrations as already applied in a hand-built pre-migration database. */
function recordAppliedMigrations(sqlite: Database.Database, hash: string, when: number): void {
	sqlite.exec(`
		CREATE TABLE __drizzle_migrations (
			id SERIAL PRIMARY KEY,
			hash text NOT NULL,
			created_at numeric
		);
		INSERT INTO __drizzle_migrations (hash, created_at)
		VALUES ('${hash}', ${when});
	`);
}

/** Builds a database at the last pre-Group-removal migration with live legacy rows. */
function legacyDatabase(file: string): void {
	const sqlite = new Database(file);
	try {
		sqlite.pragma('foreign_keys = ON');
		applyMigrationFiles(sqlite, LEGACY_MIGRATIONS);
		recordAppliedMigrations(sqlite, 'legacy-migrations', lastMigrationWhen(LEGACY_MIGRATIONS));

		sqlite.exec(`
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
	} finally {
		sqlite.close();
	}
}

/** Builds a database at the last pre-Tour migration with content, progress and Accounts. */
function preTourDatabase(file: string, withSections = true): void {
	const sqlite = new Database(file);
	try {
		sqlite.pragma('foreign_keys = OFF');
		applyMigrationFiles(sqlite, PRE_TOUR_MIGRATIONS);
		sqlite.pragma('foreign_keys = ON');
		recordAppliedMigrations(
			sqlite,
			'pre-tour-migrations',
			lastMigrationWhen(PRE_TOUR_MIGRATIONS)
		);

		sqlite.exec(`
			INSERT INTO accounts (telegram_id, display_name, is_admin, created_at)
			VALUES (7001, 'Pre-Tour admin', 1, 10), (7002, 'Pre-Tour learner', 0, 20);
		`);
		if (withSections) {
			sqlite.exec(`
				INSERT INTO sections (number, name) VALUES (1, 'Legacy section');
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
		}
	} finally {
		sqlite.close();
	}
}

/** Asserts a migrated legacy database adopted its content under HARTCO-2026 intact. */
function expectLegacyContentAdopted(db: SusaninDatabase): number {
	expect(db.select().from(tours).all()).toEqual([
		{ id: 1, alias: 'HARTCO-2026', name: 'HARTCO-2026' }
	]);
	expect(db.select().from(sections).all()).toEqual([
		{ tourId: 1, number: 1, name: 'Legacy section' }
	]);
	const topic = db.select().from(topics).get();
	if (!topic) throw new Error('Legacy topic was not adopted.');
	expect(topic).toEqual({
		id: 1,
		tourId: 1,
		sectionNumber: 1,
		position: 1,
		name: 'Legacy topic',
		side: 'left'
	});
	expect(
		db
			.select()
			.from(topicFields)
			.where(eq(topicFields.topicId, topic.id))
			.orderBy(topicFields.key)
			.all()
	).toEqual(
		[...FIELD_KEYS].sort().map((key) => ({
			topicId: topic.id,
			key,
			text: key === 'what' ? 'Legacy fact' : '',
			notApplicable: false
		}))
	);
	expect(db.select().from(fieldStates).all()).toEqual([
		{
			accountId: 2,
			topicId: topic.id,
			fieldKey: 'what',
			value: 'learned',
			gradedAt: 30
		}
	]);
	expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
	expect(db.get<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`)).toEqual({
		foreign_keys: 1
	});
	return topic.id;
}

describe('the SQLite schema keeps the domain invariants', () => {
	it('creates a fresh database with zero Tours', () => {
		const { db, close } = openDatabase(':memory:');
		expect(db.select().from(tours).all()).toEqual([]);
		close();
	});

	it('keeps Tour aliases case-sensitively unique and confines Section, Topic and Field State cascades to one Tour', () => {
		const { db, close } = freshDatabase();
		const fixtureTourId = firstTourId(db);
		const otherTour = db
			.insert(tours)
			.values({ alias: 'hartco-2026', name: 'Lowercase Hartco' })
			.returning({ id: tours.id })
			.get();
		expect(otherTour).toBeDefined();

		expect(db.select().from(tours).orderBy(tours.id).all()).toEqual([
			{ id: 1, alias: 'HARTCO-2026', name: 'HARTCO-2026' },
			{ id: otherTour!.id, alias: 'hartco-2026', name: 'Lowercase Hartco' }
		]);
		expect(() =>
			db.insert(tours).values({ alias: 'HARTCO-2026', name: 'Duplicate alias' }).run()
		).toThrow();

		db.insert(sections).values({ tourId: otherTour!.id, number: 1, name: 'Other section' }).run();
		expect(() =>
			db
				.insert(sections)
				.values({ tourId: fixtureTourId, number: 1, name: 'Duplicate section' })
				.run()
		).toThrow();

		const otherTopic = db
			.insert(topics)
			.values({
				tourId: otherTour!.id,
				sectionNumber: 1,
				position: 1,
				name: 'Other topic',
				side: null
			})
			.returning({ id: topics.id })
			.get();
		const fixtureTopic = db
			.select()
			.from(topics)
			.where(eq(topics.tourId, fixtureTourId))
			.get();
		const account = db
			.insert(accounts)
			.values({ telegramId: 9003, displayName: 'Cascade learner', createdAt: 0 })
			.returning({ id: accounts.id })
			.get();
		writeTopicFieldStates(db, {
			accountId: account!.id,
			topicId: otherTopic!.id,
			gradedAt: 1,
			states: { what: 'learned' }
		});
		writeTopicFieldStates(db, {
			accountId: account!.id,
			topicId: fixtureTopic!.id,
			gradedAt: 2,
			states: { what: 'unlearned' }
		});

		db.delete(tours).where(eq(tours.id, otherTour!.id)).run();

		expect(db.select().from(tours).all()).toEqual([
			{ id: fixtureTourId, alias: 'HARTCO-2026', name: 'HARTCO-2026' }
		]);
		expect(
			db.select().from(sections).where(eq(sections.tourId, otherTour!.id)).all()
		).toEqual([]);
		expect(db.select().from(topics).where(eq(topics.tourId, otherTour!.id)).all()).toEqual([]);
		expect(
			db.select().from(topicFields).where(eq(topicFields.topicId, otherTopic!.id)).all()
		).toEqual([]);
		expect(
			db.select().from(fieldStates).where(eq(fieldStates.topicId, otherTopic!.id)).all()
		).toEqual([]);
		expect(
			db.select().from(fieldStates).where(eq(fieldStates.topicId, fixtureTopic!.id)).all()
		).toHaveLength(1);
		expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
		close();
	});

	it('adopts a pre-Tour database with Sections into HARTCO-2026 and preserves content, progress and Accounts', () => {
		const file = join(tempDir('susanin-pre-tour-schema-'), 'pre-tour.db');
		preTourDatabase(file);

		const { db, close } = openDatabase(file);
		try {
			const topicId = expectLegacyContentAdopted(db);
			expect(db.select().from(accounts).orderBy(accounts.id).all()).toEqual([
				{
					id: 1,
					telegramId: 7001,
					displayName: 'Pre-Tour admin',
					isAdmin: true,
					createdAt: 10
				},
				{
					id: 2,
					telegramId: 7002,
					displayName: 'Pre-Tour learner',
					isAdmin: false,
					createdAt: 20
				}
			]);

			const nextTopic = db
				.insert(topics)
				.values({
					tourId: 1,
					sectionNumber: 1,
					position: 2,
					name: 'Next topic',
					side: null
				})
				.returning({ id: topics.id })
				.get();
			expect(nextTopic!.id).toBeGreaterThan(topicId);
			expect(
				db.select().from(topicFields).where(eq(topicFields.topicId, nextTopic!.id)).all()
			).toHaveLength([...FIELD_KEYS].length);
			expect(() =>
				db
					.delete(topicFields)
					.where(eq(topicFields.topicId, nextTopic!.id))
					.run()
			).toThrow(/exactly six fields/);
			expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
			expect(db.get<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`)).toEqual({
				foreign_keys: 1
			});
		} finally {
			close();
		}
	});

	it('leaves a pre-Tour database without Sections at zero Tours', () => {
		const file = join(tempDir('susanin-pre-tour-empty-'), 'pre-tour.db');
		preTourDatabase(file, false);

		const { db, close } = openDatabase(file);
		try {
			expect(db.select().from(tours).all()).toEqual([]);
			expect(db.select().from(accounts).all()).toHaveLength(2);
			expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
		} finally {
			close();
		}
	});

	it('creates exactly six fields for a new topic and refuses to lose one', () => {
		const { db, close } = freshDatabase();
		const tourId = firstTourId(db);
		db.insert(sections).values({ tourId, number: 26, name: 'Test section' }).run();
		const topic = db
			.insert(topics)
			.values({ tourId, sectionNumber: 26, position: 1, name: 'Test topic' })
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
		const tourId = firstTourId(db);
		db.insert(sections).values({ tourId, number: 26, name: 'Test section' }).run();
		const topic = db
			.insert(topics)
			.values({ tourId, sectionNumber: 26, position: 1, name: 'Test topic' })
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
		const tables = tableNames(db);
		expect(tables).not.toContain('groups');
		expect(tables).not.toContain('group_sections');

		expect(columnNames(db, 'accounts')).not.toContain('group_name');

		const accountForeignKeys = db
			.all<{ table: string }>(sql`PRAGMA foreign_key_list(accounts)`)
			.map((foreignKey) => foreignKey.table);
		expect(accountForeignKeys).not.toContain('groups');
		close();
	});

	it('drops the Group schema while preserving Accounts and Tour content', () => {
		const file = join(tempDir('susanin-legacy-schema-'), 'legacy.db');
		legacyDatabase(file);

		const { db, close } = openDatabase(file);
		try {
			const tables = tableNames(db);
			expect(tables).not.toContain('groups');
			expect(tables).not.toContain('group_sections');

			expect(columnNames(db, 'accounts')).not.toContain('group_name');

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
			expectLegacyContentAdopted(db);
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
