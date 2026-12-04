import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { FIELD_KEYS, type Group } from '@susanin/shared';
import { openDatabase, type SusaninDatabase } from '../src/db';
import { ensureGroups } from '../src/db/groups';
import {
	accounts,
	fieldStates,
	groupSections,
	sections,
	topicFields,
	topics
} from '../src/db/schema';
import { parseContent } from '../src/import/content';
import { importContent } from '../src/import/import-content';
import { writeTopicFieldStates } from '../src/store/field-states';

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve('tsx')).href;
const CLI = fileURLToPath(new URL('../src/import/cli.ts', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/content.yaml', import.meta.url));
const fixtureText = readFileSync(FIXTURE, 'utf8');

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), 'susanin-import-'));
}

type RunResult = { status: number | null; stdout: string; stderr: string };

/** Runs the import CLI as a real subprocess in an isolated working directory. */
function runImport(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
): RunResult {
	const env = { ...process.env };
	delete env.SUSANIN_INSTANCE;
	delete env.DATABASE_FILE;
	const result = spawnSync(process.execPath, ['--import', TSX_LOADER, CLI, ...args], {
		cwd,
		encoding: 'utf8',
		input: options.stdin ?? '',
		timeout: 20_000,
		env: { ...env, ...options.env }
	});
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function devFile(cwd: string): string {
	return join(cwd, 'data', 'susanin-dev.db');
}

function prodFile(cwd: string): string {
	return join(cwd, 'prod.db');
}

/** Creates the instance database with the five Groups but no content. */
function provisionGroups(cwd: string, file: string = devFile(cwd)): void {
	const { db, close } = openDatabase(file);
	ensureGroups(db);
	close();
}

/** Provisions Groups plus the committed fixture through the real import path. */
function provisionFixture(cwd: string, file: string = devFile(cwd)): void {
	const { db, close } = openDatabase(file);
	ensureGroups(db);
	importContent({ db, content: parseContent(fixtureText), resetProgress: false });
	close();
}

/** Adds one onboarded account and grades its first topic's what/when fields. */
function addLearnerWithStates(
	db: SusaninDatabase,
	input: { telegramId: number; group: Group; learned: boolean }
): void {
	const account = db
		.insert(accounts)
		.values({
			telegramId: input.telegramId,
			displayName: `Learner ${input.telegramId}`,
			groupName: input.group,
			createdAt: 1
		})
		.returning({ id: accounts.id })
		.get();
	const topic = db.select().from(topics).where(eq(topics.sectionNumber, 1)).get();
	if (!account || !topic) throw new Error('Fixture content is missing.');
	writeTopicFieldStates(db, {
		accountId: account.id,
		topicId: topic.id,
		gradedAt: 2,
		states: {
			what: input.learned ? 'learned' : 'unlearned',
			when: input.learned ? 'learned' : 'unlearned'
		}
	});
}

/** Every content and identity row, for asserting a database is untouched. */
function snapshot(db: SusaninDatabase) {
	return {
		sections: db.select().from(sections).orderBy(sections.number).all(),
		topics: db.select().from(topics).orderBy(topics.id).all(),
		fields: db.select().from(topicFields).orderBy(topicFields.topicId, topicFields.key).all(),
		states: db.select().from(fieldStates).all(),
		assignments: db.select().from(groupSections).all(),
		accounts: db.select().from(accounts).all()
	};
}

function fieldsOf(db: SusaninDatabase, topicId: number) {
	return db.select().from(topicFields).where(eq(topicFields.topicId, topicId)).all();
}

describe('provisioning content from the YAML fixture', () => {
	it('writes sections, ordered topics, sides and all six fields', () => {
		const cwd = tempDir();
		provisionGroups(cwd);

		const { status, stdout } = runImport(cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(0);
		expect(stdout).toContain('Imported 5 sections and 8 topics.');

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).orderBy(sections.number).all()).toEqual([
			{ number: 1, name: 'Example Waterfront' },
			{ number: 2, name: 'Sample Old Town' },
			{ number: 3, name: 'Made-up Hillside' },
			{ number: 4, name: 'Imaginary Bay' },
			{ number: 5, name: 'Pretend Village' }
		]);

		const sectionOne = db
			.select()
			.from(topics)
			.where(eq(topics.sectionNumber, 1))
			.orderBy(topics.position)
			.all();
		expect(sectionOne.map((topic) => [topic.position, topic.name, topic.side])).toEqual([
			[1, 'Sample Ferry Pier', 'left'],
			[2, 'Fictional Clock Tower', 'right'],
			[3, 'Unnamed Statue', null]
		]);

		for (const topic of db.select().from(topics).all()) {
			expect(fieldsOf(db, topic.id).map((field) => field.key).sort()).toEqual(
				[...FIELD_KEYS].sort()
			);
		}

		const pier = sectionOne[0];
		expect(
			fieldsOf(db, pier.id)
				.sort((left, right) => left.key.localeCompare(right.key))
				.map((field) => [field.key, field.text, field.notApplicable])
		).toEqual([
			['how', 'Walk the example promenade to the pier gate.', false],
			['what', 'A fictional pier where the example ferry docks.', false],
			['when', 'Built in the invented year 1901.', false],
			['where', 'At the eastern edge of the example waterfront.', false],
			['who', '', true],
			['why', '', true]
		]);

		const clockTower = sectionOne[1];
		const towerFields = fieldsOf(db, clockTower.id);
		expect(towerFields.find((field) => field.key === 'where')).toEqual(
			expect.objectContaining({ text: '', notApplicable: false })
		);
		expect(towerFields.find((field) => field.key === 'who')).toEqual(
			expect.objectContaining({ text: '', notApplicable: true })
		);

		expect(db.select().from(groupSections).orderBy(groupSections.sectionNumber).all()).toEqual([
			{ groupName: 'A', sectionNumber: 1 },
			{ groupName: 'B', sectionNumber: 2 },
			{ groupName: 'C', sectionNumber: 3 },
			{ groupName: 'D', sectionNumber: 4 },
			{ groupName: 'E', sectionNumber: 5 }
		]);
		close();
	});

	it('re-import overwrites admin edits: the file is the source of truth', () => {
		const cwd = tempDir();
		provisionFixture(cwd);

		const edit = openDatabase(devFile(cwd));
		edit.db.update(sections).set({ name: 'Renamed by an admin' }).where(eq(sections.number, 1)).run();
		const pier = edit.db.select().from(topics).where(eq(topics.sectionNumber, 1)).get();
		edit.db.update(topics).set({ name: 'Admin Topic Name' }).where(eq(topics.id, pier!.id)).run();
		edit.db
			.update(topicFields)
			.set({ text: 'An admin correction.' })
			.where(eq(topicFields.topicId, pier!.id))
			.run();
		// The admin moved section 1 from group A to group B in the cohort map.
		edit.db.delete(groupSections).where(eq(groupSections.sectionNumber, 1)).run();
		edit.db.insert(groupSections).values({ groupName: 'B', sectionNumber: 1 }).run();
		edit.close();

		const { status } = runImport(cwd, ['--dev', '--file', FIXTURE]);
		expect(status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).where(eq(sections.number, 1)).get()).toEqual({
			number: 1,
			name: 'Example Waterfront'
		});
		const restored = db.select().from(topics).where(eq(topics.sectionNumber, 1)).get();
		expect(restored?.name).toBe('Sample Ferry Pier');
		expect(fieldsOf(db, restored!.id).every((field) => field.text !== 'An admin correction.')).toBe(
			true
		);
		// The file's assignment wins and the unique index keeps one group per section.
		expect(db.select().from(groupSections).where(eq(groupSections.sectionNumber, 1)).all()).toEqual([
			{ groupName: 'A', sectionNumber: 1 }
		]);
		close();
	});

	it('a section without a group in the file loses its stored assignment', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const file = join(cwd, 'unassigned.yaml');
		writeFileSync(
			file,
			[
				'sections:',
				'  - number: 1',
				'    name: Example Waterfront',
				'    topics:',
				'      - name: Sample Ferry Pier',
				'        fields:',
				'          what:',
				'            text: A fictional pier where the example ferry docks.',
				''
			].join('\n')
		);

		const { status } = runImport(cwd, ['--dev', '--file', file]);
		expect(status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(groupSections).where(eq(groupSections.sectionNumber, 1)).all()).toEqual(
			[]
		);
		// Sections the file does not name keep their stored assignment.
		expect(db.select().from(groupSections).where(eq(groupSections.sectionNumber, 2)).all()).toEqual([
			{ groupName: 'B', sectionNumber: 2 }
		]);
		close();
	});

	it('omitted keys, null entries and empty text all mean unwritten and applicable', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		const file = join(cwd, 'sparse.yaml');
		writeFileSync(
			file,
			[
				'sections:',
				'  - number: 1',
				'    name: Sparse Section',
				'    group: A',
				'    topics:',
				'      - name: Sparse Topic',
				'        fields:',
				'          what:',
				'            text: The only authored fact.',
				'          when: null',
				'          where: {}',
				''
			].join('\n')
		);

		const { status } = runImport(cwd, ['--dev', '--file', file]);
		expect(status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const topic = db.select().from(topics).get();
		const fields = fieldsOf(db, topic!.id);
		expect(fields).toHaveLength(6);
		expect(fields.find((field) => field.key === 'what')?.text).toBe('The only authored fact.');
		for (const key of ['when', 'where', 'why', 'who', 'how']) {
			expect(fields.find((field) => field.key === key)).toEqual(
				expect.objectContaining({ text: '', notApplicable: false })
			);
		}
		close();
	});
});

describe('the import contract at the process boundary', () => {
	it('a missing content file warns, exits zero and touches nothing', () => {
		const cwd = tempDir();

		const { status, stderr } = runImport(cwd, ['--dev', '--file', join(cwd, 'missing.yaml')]);

		expect(status).toBe(0);
		expect(stderr).toMatch(/[Ww]arning/);
		expect(stderr).toMatch(/not found/);
		expect(stderr).toMatch(/nothing was imported/);
		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('refuses when Groups are absent and points at db:reset', () => {
		const cwd = tempDir();
		const { close } = openDatabase(devFile(cwd));
		close();

		const { status, stderr } = runImport(cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(1);
		expect(stderr).toMatch(/db:reset/);
		const { db, close: closeAgain } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).all()).toEqual([]);
		expect(db.select().from(topics).all()).toEqual([]);
		closeAgain();
	});

	it('blocks when Field States exist and names --reset-progress', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const setup = openDatabase(devFile(cwd));
		addLearnerWithStates(setup.db, { telegramId: 9100, group: 'A', learned: true });
		const before = snapshot(setup.db);
		setup.close();

		const { status, stderr } = runImport(cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(1);
		expect(stderr).toMatch(/--reset-progress/);
		const { db, close } = openDatabase(devFile(cwd));
		expect(snapshot(db)).toEqual(before);
		close();
	});

	it('--reset-progress wipes Field States but keeps Accounts and memberships', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const setup = openDatabase(devFile(cwd));
		addLearnerWithStates(setup.db, { telegramId: 9100, group: 'A', learned: true });
		setup.close();

		const { status } = runImport(cwd, ['--dev', '--reset-progress', '--file', FIXTURE]);
		expect(status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual([
			expect.objectContaining({ telegramId: 9100, groupName: 'A' })
		]);
		expect(db.select().from(topics).all()).toHaveLength(8);
		close();
	});

	it('the old brief/syllabus text flags are gone', () => {
		const cwd = tempDir();
		for (const args of [
			['--dev', '--brief', 'x.txt'],
			['--dev', '--syllabus', 'x.txt'],
			['--dev', '--reset']
		]) {
			const { status, stderr } = runImport(cwd, args);
			expect(status).toBe(1);
			expect(stderr).toMatch(/Unknown argument/);
		}
	});
});

describe('invalid content files leave the database untouched', () => {
	const cases: Array<{ name: string; yaml: string; message: RegExp }> = [
		{
			name: 'an unknown side',
			yaml: 'sections:\n  - number: 1\n    name: S\n    topics:\n      - name: T\n        side: middle\n',
			message: /side/
		},
		{
			name: 'an unknown field key',
			yaml: 'sections:\n  - number: 1\n    name: S\n    topics:\n      - name: T\n        fields:\n          whatt:\n            text: typo\n',
			message: /whatt/
		},
		{
			name: 'a duplicate section number',
			yaml: 'sections:\n  - number: 1\n    name: S\n  - number: 1\n    name: S2\n',
			message: /duplicate section number/
		},
		{
			name: 'a topic without a name',
			yaml: 'sections:\n  - number: 1\n    name: S\n    topics:\n      - side: left\n',
			message: /name/
		},
		{
			name: 'a non-boolean notApplicable',
			yaml: 'sections:\n  - number: 1\n    name: S\n    topics:\n      - name: T\n        fields:\n          who:\n            notApplicable: yes please\n',
			message: /notApplicable/
		},
		{
			name: 'broken YAML syntax',
			yaml: 'sections: [\n',
			message: /YAML/
		}
	];

	for (const testCase of cases) {
		it(`refuses ${testCase.name}`, () => {
			const cwd = tempDir();
			provisionFixture(cwd);
			const before = (() => {
				const { db, close } = openDatabase(devFile(cwd));
				const rows = snapshot(db);
				close();
				return rows;
			})();
			const file = join(cwd, 'invalid.yaml');
			writeFileSync(file, testCase.yaml);

			const { status, stderr } = runImport(cwd, ['--dev', '--file', file]);

			expect(status).toBe(1);
			expect(stderr).toMatch(testCase.message);
			const { db, close } = openDatabase(devFile(cwd));
			expect(snapshot(db)).toEqual(before);
			close();
		});
	}
});

describe('prod --reset-progress confirmation', () => {
	function provisionProdWithProgress(cwd: string): void {
		provisionFixture(cwd, prodFile(cwd));
		const { db, close } = openDatabase(prodFile(cwd));
		addLearnerWithStates(db, { telegramId: 9100, group: 'A', learned: true });
		addLearnerWithStates(db, { telegramId: 9200, group: 'B', learned: false });
		close();
	}

	const prodEnv = (cwd: string) => ({ DATABASE_FILE: prodFile(cwd) });

	it('shows exact progress counts and proceeds when the operator types prod', () => {
		const cwd = tempDir();
		provisionProdWithProgress(cwd);

		const { status, stdout } = runImport(cwd, ['--prod', '--reset-progress', '--file', FIXTURE], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Field States: 4 \(2 learned, 2 unlearned\) across 2 account/);
		expect(stdout).toMatch(/Type "prod" to proceed/);
		const { db, close } = openDatabase(prodFile(cwd));
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toHaveLength(2);
		close();
	});

	it('a wrong answer aborts nonzero with nothing touched', () => {
		const cwd = tempDir();
		provisionProdWithProgress(cwd);
		const setup = openDatabase(prodFile(cwd));
		const before = snapshot(setup.db);
		setup.close();

		const { status, stderr } = runImport(cwd, ['--prod', '--reset-progress', '--file', FIXTURE], {
			stdin: 'yes\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		const { db, close } = openDatabase(prodFile(cwd));
		expect(snapshot(db)).toEqual(before);
		close();
	});

	it('EOF on stdin aborts nonzero with nothing touched', () => {
		const cwd = tempDir();
		provisionProdWithProgress(cwd);
		const setup = openDatabase(prodFile(cwd));
		const before = snapshot(setup.db);
		setup.close();

		const { status, stderr } = runImport(cwd, ['--prod', '--reset-progress', '--file', FIXTURE], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		const { db, close } = openDatabase(prodFile(cwd));
		expect(snapshot(db)).toEqual(before);
		close();
	});

	it('never prompts when there is no progress to wipe', () => {
		const cwd = tempDir();
		provisionGroups(cwd, prodFile(cwd));

		const { status, stdout } = runImport(cwd, ['--prod', '--reset-progress', '--file', FIXTURE], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).not.toMatch(/Type "prod"/);
		expect(stdout).toContain('Imported 5 sections and 8 topics.');
	});

	it('dev --reset-progress never prompts', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const setup = openDatabase(devFile(cwd));
		addLearnerWithStates(setup.db, { telegramId: 9100, group: 'A', learned: true });
		setup.close();

		const { status, stdout } = runImport(cwd, ['--dev', '--reset-progress', '--file', FIXTURE], {
			stdin: ''
		});

		expect(status).toBe(0);
		expect(stdout).not.toMatch(/Type "prod"/);
	});
});
