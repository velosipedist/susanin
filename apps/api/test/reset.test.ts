import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { GROUPS, type Group } from '@susanin/shared';
import { createApp } from '../src/app';
import { openDatabase, type SusaninDatabase } from '../src/db';
import { ensureGroups } from '../src/db/groups';
import {
	accounts,
	fieldStates,
	groupSections,
	groups,
	inviteAttempts,
	sections,
	topicFields,
	topics
} from '../src/db/schema';
import { parseContent } from '../src/import/content';
import { importContent } from '../src/import/import-content';
import { writeTopicFieldStates } from '../src/store/field-states';
import { getHome, onboardLearner, signIn, testConfig } from './helpers';

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve('tsx')).href;
const CLI = fileURLToPath(new URL('../src/reset/cli.ts', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/content.yaml', import.meta.url));
const fixtureText = readFileSync(FIXTURE, 'utf8');

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), 'susanin-reset-'));
}

type RunResult = { status: number | null; stdout: string; stderr: string };

/** Runs the reset CLI as a real subprocess in an isolated working directory. */
function runReset(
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

const prodEnv = (cwd: string) => ({ DATABASE_FILE: prodFile(cwd) });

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

/**
 * A walked-through database: two learners with verdicts, one grouped admin, one
 * account still choosing its group, and a failed invite attempt.
 */
function provisionWalkedState(cwd: string, file: string = devFile(cwd)): void {
	provisionFixture(cwd, file);
	const { db, close } = openDatabase(file);
	addLearnerWithStates(db, { telegramId: 9100, group: 'A', learned: true });
	addLearnerWithStates(db, { telegramId: 9200, group: 'B', learned: false });
	db.insert(accounts)
		.values({ telegramId: 9300, displayName: 'Admin', groupName: 'C', isAdmin: true, createdAt: 1 })
		.run();
	db.insert(accounts)
		.values({ telegramId: 9400, displayName: 'Awaiting group', groupName: null, createdAt: 1 })
		.run();
	db.insert(inviteAttempts).values({ telegramId: 9500, attemptedAt: 1 }).run();
	close();
}

/** Every row the reset touches or keeps, for asserting exact database effects. */
function snapshot(db: SusaninDatabase) {
	return {
		groups: db.select().from(groups).orderBy(groups.name).all(),
		sections: db.select().from(sections).orderBy(sections.number).all(),
		topics: db.select().from(topics).orderBy(topics.id).all(),
		fields: db.select().from(topicFields).orderBy(topicFields.topicId, topicFields.key).all(),
		states: db.select().from(fieldStates).all(),
		assignments: db.select().from(groupSections).all(),
		accounts: db.select().from(accounts).all(),
		attempts: db.select().from(inviteAttempts).all()
	};
}

function snapshotOf(file: string) {
	const { db, close } = openDatabase(file);
	const rows = snapshot(db);
	close();
	return rows;
}

function expectGroupsOnly(db: SusaninDatabase): void {
	expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(
		GROUPS.map((name) => ({ name }))
	);
	expect(db.select().from(accounts).all()).toEqual([]);
	expect(db.select().from(fieldStates).all()).toEqual([]);
	expect(db.select().from(inviteAttempts).all()).toEqual([]);
	expect(db.select().from(sections).all()).toEqual([]);
	expect(db.select().from(topics).all()).toEqual([]);
	expect(db.select().from(topicFields).all()).toEqual([]);
	expect(db.select().from(groupSections).all()).toEqual([]);
}

describe('the reset flag contract', () => {
	it('exits nonzero with usage when no instance is supplied', () => {
		const { status, stderr } = runReset(tempDir(), []);

		expect(status).toBe(1);
		expect(stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(stderr).toMatch(/Usage: pnpm db:reset --dev\|--prod/);
	});

	it('rejects doubled and conflicting instance flags', () => {
		for (const args of [['--dev', '--dev'], ['--prod', '--prod'], ['--dev', '--prod']]) {
			const { status, stderr } = runReset(tempDir(), args);
			expect(status).toBe(1);
			expect(stderr).toMatch(/exactly one of --dev or --prod/);
		}
	});

	it('rejects unknown arguments', () => {
		const { status, stderr } = runReset(tempDir(), ['--dev', '--force']);

		expect(status).toBe(1);
		expect(stderr).toMatch(/Unknown argument: --force/);
	});

	it('shows the instance vocabulary in --help', () => {
		const { status, stdout } = runReset(tempDir(), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toMatch(/--dev\|--prod/);
	});
});

describe('dev reset at the process boundary', () => {
	it('provisions a fresh checkout: database, Groups and fixture content', () => {
		const cwd = tempDir();

		const { status, stdout } = runReset(cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(0);
		expect(stdout).toContain('Imported 5 sections and 8 topics.');
		expect(existsSync(devFile(cwd))).toBe(true);
		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(
			GROUPS.map((name) => ({ name }))
		);
		expect(db.select().from(sections).all()).toHaveLength(5);
		expect(db.select().from(topics).all()).toHaveLength(8);
		close();
	});

	it('wipes every Account, verdict, membership, attempt and content row, then re-imports', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		// An admin moved section 1 away from the file's assignment.
		const edit = openDatabase(devFile(cwd));
		edit.db.delete(groupSections).where(eq(groupSections.sectionNumber, 1)).run();
		edit.db.insert(groupSections).values({ groupName: 'B', sectionNumber: 1 }).run();
		edit.close();

		const { status } = runReset(cwd, ['--dev', '--file', FIXTURE]);
		expect(status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(accounts).all()).toEqual([]);
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(inviteAttempts).all()).toEqual([]);
		expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(
			GROUPS.map((name) => ({ name }))
		);
		// Content is provisioned from the file again, assignment included.
		expect(db.select().from(sections).all()).toHaveLength(5);
		expect(db.select().from(topics).all()).toHaveLength(8);
		expect(db.select().from(groupSections).where(eq(groupSections.sectionNumber, 1)).all()).toEqual([
			{ groupName: 'A', sectionNumber: 1 }
		]);
		close();
	});

	it('ensures Groups that are missing instead of refusing like import', () => {
		const cwd = tempDir();
		const { db, close } = openDatabase(devFile(cwd));
		db.insert(groups).values([{ name: 'A' }, { name: 'B' }]).run();
		close();

		const { status } = runReset(cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(0);
		const after = openDatabase(devFile(cwd));
		expect(after.db.select().from(groups).orderBy(groups.name).all()).toEqual(
			GROUPS.map((name) => ({ name }))
		);
		after.close();
	});

	it('never prompts, even with a walked-through database and closed stdin', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);

		const { status, stdout } = runReset(cwd, ['--dev', '--file', FIXTURE], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).not.toMatch(/Type "prod"/);
	});

	it('an invalid content file fails the import after the wipe, leaving Groups-only', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const file = join(cwd, 'invalid.yaml');
		writeFileSync(file, 'sections: [\n');

		const { status, stderr } = runReset(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toMatch(/Invalid content file/);
		const { db, close } = openDatabase(devFile(cwd));
		expectGroupsOnly(db);
		close();
	});
});

describe('the Groups-only state is runnable', () => {
	it('a missing content file warns, exits zero and leaves Onboarding working with empty Scope', async () => {
		const cwd = tempDir();

		const { status, stderr } = runReset(cwd, ['--dev', '--file', join(cwd, 'missing.yaml')]);

		expect(status).toBe(0);
		expect(stderr).toMatch(/[Ww]arning/);
		expect(stderr).toMatch(/not found/);
		expect(stderr).toMatch(/nothing was imported/);

		const { db, close } = openDatabase(devFile(cwd));
		expectGroupsOnly(db);

		// The real HTTP seam: Onboarding completes, Scope is empty, no cards.
		const config = testConfig({ databaseFile: devFile(cwd) });
		const app = createApp({ db, config });
		const api = { app, db, config, close };
		const joined = await onboardLearner(api, { telegramId: 501, firstName: 'Mei', group: 'A' });
		expect(joined.ok).toBe(true);

		const { cookie } = await signIn(api, { telegramId: 501, firstName: 'Mei' });
		const home = await getHome(api, cookie);
		expect(home.ok).toBe(true);
		expect(await home.json()).toEqual({
			account: { firstName: 'Mei', group: 'A' },
			sections: [],
			totalSections: 0
		});

		const run = await app.request('/api/runs/learn-new', { headers: { cookie } });
		expect(run.ok).toBe(true);
		expect(await run.json()).toEqual({ kind: 'learn-new', cards: [] });
		close();
	});
});

describe('prod reset confirmation', () => {
	it('shows exact destruction counts and proceeds when the operator types prod', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));

		const { status, stdout } = runReset(cwd, ['--prod', '--file', FIXTURE], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Accounts: 4 \(3 learners, 1 admin\)/);
		expect(stdout).toMatch(/Group memberships: 3/);
		expect(stdout).toMatch(/Field States: 4 \(2 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/Sections: 5, Topics: 8/);
		expect(stdout).toMatch(/Type "prod" to proceed/);
		expect(stdout).toContain('Imported 5 sections and 8 topics.');

		const { db, close } = openDatabase(prodFile(cwd));
		expect(db.select().from(accounts).all()).toEqual([]);
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(inviteAttempts).all()).toEqual([]);
		expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(
			GROUPS.map((name) => ({ name }))
		);
		expect(db.select().from(topics).all()).toHaveLength(8);
		close();
	});

	it('a wrong answer aborts nonzero with nothing touched', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stderr } = runReset(cwd, ['--prod', '--file', FIXTURE], {
			stdin: 'yes\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('EOF on stdin aborts nonzero with nothing touched', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stderr } = runReset(cwd, ['--prod', '--file', FIXTURE], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('an aborted first boot never creates the database file', () => {
		const cwd = tempDir();

		const { status, stderr } = runReset(cwd, ['--prod', '--file', FIXTURE], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(existsSync(prodFile(cwd))).toBe(false);
	});

	it('a confirmed first boot provisions the database from nothing', () => {
		const cwd = tempDir();

		const { status, stdout } = runReset(cwd, ['--prod', '--file', FIXTURE], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Accounts: 0 \(0 learners, 0 admins\)/);
		expect(stdout).toContain('Imported 5 sections and 8 topics.');
		const { db, close } = openDatabase(prodFile(cwd));
		expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(
			GROUPS.map((name) => ({ name }))
		);
		expect(db.select().from(topics).all()).toHaveLength(8);
		close();
	});
});
