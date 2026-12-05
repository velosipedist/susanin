import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { openDatabase } from '../src/db';
import { accounts, inviteAttempts } from '../src/db/schema';
import {
	addLearnerWithStates,
	devFile,
	expectGroupsOnly,
	prodEnv,
	prodFile,
	provisionFixture,
	runCli,
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';
import { getHome, onboardLearner, signIn, testConfig } from './helpers';

const CLI = fileURLToPath(new URL('../src/init/cli.ts', import.meta.url));

function tempDir(): string {
	return makeTempDir('susanin-init-');
}

/** Runs the init CLI as a real subprocess in an isolated working directory. */
function runInit(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCli(CLI, cwd, args, options);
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

/** Names every user table SQLite currently stores, excluding its internal tables. */
function userTables(file: string): string[] {
	const { db, close } = openDatabase(file);
	const rows = db.all<{ name: string }>(
		sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
	);
	close();
	return rows.map((row) => row.name);
}

/** A Groups-only database completes Onboarding, returns an empty Scope and serves no cards. */
async function expectGroupsOnlyStateIsRunnable(cwd: string): Promise<void> {
	const { db, close } = openDatabase(devFile(cwd));
	const config = testConfig({ databaseFile: devFile(cwd) });
	const app = createApp({ db, config });
	const api = { app, db, config, close };

	const joined = await onboardLearner(api, {
		telegramId: 6201,
		firstName: 'Mei',
		group: 'A'
	});
	expect(joined.ok).toBe(true);

	const { cookie } = await signIn(api, { telegramId: 6201, firstName: 'Mei' });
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
}

describe('the init flag contract', () => {
	it('exits nonzero with usage when no instance is supplied', () => {
		const cwd = tempDir();

		const { status, stderr } = runInit(cwd, []);

		expect(status).toBe(1);
		expect(stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(stderr).toMatch(/Usage: pnpm db:init --dev\|--prod/);
		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('rejects doubled and conflicting instance flags before creating anything', () => {
		const cwd = tempDir();

		for (const args of [['--dev', '--dev'], ['--prod', '--prod'], ['--dev', '--prod']]) {
			const { status, stderr } = runInit(cwd, args);
			expect(status).toBe(1);
			expect(stderr).toMatch(/exactly one of --dev or --prod/);
			expect(stderr).toMatch(/Usage: pnpm db:init --dev\|--prod/);
		}

		expect(existsSync(devFile(cwd))).toBe(false);
		expect(existsSync(prodFile(cwd))).toBe(false);
	});

	it('rejects an unknown instance flag with usage and creates nothing', () => {
		const cwd = tempDir();

		const { status, stderr } = runInit(cwd, ['--staging']);

		expect(status).toBe(1);
		expect(stderr).toMatch(/Unknown argument: --staging/);
		expect(stderr).toMatch(/Usage: pnpm db:init --dev\|--prod/);
		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('requires the flag even when SUSANIN_INSTANCE is set', () => {
		const cwd = tempDir();

		const { status, stderr } = runInit(cwd, [], { env: { SUSANIN_INSTANCE: 'dev' } });

		expect(status).toBe(1);
		expect(stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('rejects --wipe without an instance and creates nothing', () => {
		const cwd = tempDir();

		const { status, stderr } = runInit(cwd, ['--wipe'], { stdin: 'prod\n' });

		expect(status).toBe(1);
		expect(stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(stderr).toMatch(/Usage: pnpm db:init --dev\|--prod/);
		expect(existsSync(devFile(cwd))).toBe(false);
		expect(existsSync(prodFile(cwd))).toBe(false);
	});

	it('shows the instance vocabulary and --wipe in --help', () => {
		const { status, stdout } = runInit(tempDir(), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toMatch(/Usage: pnpm db:init --dev\|--prod/);
		expect(stdout).toMatch(/Instances \(exactly one is required\):/);
		expect(stdout).toMatch(/--dev\s+Local dev database/);
		expect(stdout).toMatch(/--prod\s+Prod database/);
		expect(stdout).toMatch(/--wipe\s+Drop every user table/);
	});
});

describe('a first dev init', () => {
	it('creates the database, applies migrations and ensures only the five Groups', () => {
		const cwd = tempDir();

		const { status, stdout } = runInit(cwd, ['--dev']);

		expect(status).toBe(0);
		expect(stdout).toMatch(/Groups A–E/);
		expect(stdout).toMatch(/no content/i);
		expect(existsSync(devFile(cwd))).toBe(true);

		const { db, close } = openDatabase(devFile(cwd));
		expectGroupsOnly(db);
		close();
	});
});

describe('a first prod init', () => {
	it('creates the configured prod database with the five Groups and no content', () => {
		const cwd = tempDir();

		const { status } = runInit(cwd, ['--prod'], { env: prodEnv(cwd) });

		expect(status).toBe(0);
		expect(existsSync(prodFile(cwd))).toBe(true);

		const { db, close } = openDatabase(prodFile(cwd));
		expectGroupsOnly(db);
		close();
	});
});

describe('rerunning init over an installed database', () => {
	it('changes no rows and destroys no content, accounts, memberships or progress', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const installed = openDatabase(devFile(cwd));
		addLearnerWithStates(installed.db, { telegramId: 6101, group: 'A', learned: true });
		installed.db
			.insert(accounts)
			.values({ telegramId: 6102, displayName: 'Awaiting group', groupName: null, createdAt: 1 })
			.run();
		installed.db.insert(inviteAttempts).values({ telegramId: 6103, attemptedAt: 1 }).run();
		installed.close();
		const before = snapshotOf(devFile(cwd));

		const { status } = runInit(cwd, ['--dev']);

		expect(status).toBe(0);
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});
});

describe('the Groups-only state after init', () => {
	it('completes Onboarding, returns an empty Scope and serves no cards', async () => {
		const cwd = tempDir();
		expect(runInit(cwd, ['--dev']).status).toBe(0);

		await expectGroupsOnlyStateIsRunnable(cwd);
	});
});

describe('db:init --wipe on dev', () => {
	it('drops every user table including the migration journal and leaves only the five Groups', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const sentinel = openDatabase(devFile(cwd));
		sentinel.db.run(sql.raw('CREATE TABLE wipe_sentinel (value text)'));
		sentinel.db.run(sql.raw("INSERT INTO wipe_sentinel (value) VALUES ('tracked')"));
		sentinel.close();

		const { status, stdout } = runInit(cwd, ['--dev', '--wipe'], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).toMatch(/Wiped/);
		expect(stdout).toMatch(/Groups A–E/);
		expect(stdout).not.toMatch(/Type "prod" to proceed/);
		expect(existsSync(devFile(cwd))).toBe(true);

		const { db, close } = openDatabase(devFile(cwd));
		expectGroupsOnly(db);
		const journal = db.get<{ count: number }>(
			sql`SELECT count(*) AS count FROM __drizzle_migrations`
		);
		expect(journal?.count).toBe(1);
		close();

		expect(userTables(devFile(cwd))).not.toContain('wipe_sentinel');
	});

	it('is usable again: Onboarding works and the Scope is empty', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);

		expect(runInit(cwd, ['--dev', '--wipe'], { stdin: '' }).status).toBe(0);

		await expectGroupsOnlyStateIsRunnable(cwd);
	});
});

describe('db:init --wipe on prod', () => {
	it('shows exact destruction counts and proceeds when the operator types prod', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));

		const { status, stdout } = runInit(cwd, ['--prod', '--wipe'], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Accounts: 4 \(3 learners, 1 admin\)/);
		expect(stdout).toMatch(/Group memberships: 3/);
		expect(stdout).toMatch(/Field States: 4 \(2 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/Invite attempts: 1/);
		expect(stdout).toMatch(/Groups: 5/);
		expect(stdout).toMatch(/Sections: 5, Topics: 8, Fields: 48/);
		expect(stdout).toMatch(/Group→section assignments: 5/);
		expect(stdout).toMatch(/Type "prod" to proceed/);

		const { db, close } = openDatabase(prodFile(cwd));
		expectGroupsOnly(db);
		close();
	});

	it('a wrong answer aborts nonzero with nothing touched', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stderr } = runInit(cwd, ['--prod', '--wipe'], {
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

		const { status, stderr } = runInit(cwd, ['--prod', '--wipe'], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('an aborted first boot never creates the database file', () => {
		const cwd = tempDir();

		const { status, stderr } = runInit(cwd, ['--prod', '--wipe'], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(existsSync(prodFile(cwd))).toBe(false);
	});

	it('a confirmed first boot wipes nothing and provisions the structure', () => {
		const cwd = tempDir();

		const { status, stdout } = runInit(cwd, ['--prod', '--wipe'], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Accounts: 0 \(0 learners, 0 admins\)/);
		expect(stdout).toMatch(/Sections: 0, Topics: 0, Fields: 0/);

		const { db, close } = openDatabase(prodFile(cwd));
		expectGroupsOnly(db);
		close();
	});
});
