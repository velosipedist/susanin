import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db';
import { accounts, inviteAttempts, tours } from '../src/db/schema';
import {
	addLearnerWithStates,
	devFile,
	expectEmptySchema,
	prodEnv,
	prodFile,
	provisionFixture,
	provisionWalkedState,
	runCli,
	snapshotOf,
	tableNames,
	tempDir as makeTempDir
} from './cli-helpers';
import { expectEmptySchemaStateIsRunnable } from './helpers';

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

/** Names every user table SQLite currently stores, excluding its internal tables. */
function userTables(file: string): string[] {
	const { db, close } = openDatabase(file);
	try {
		return tableNames(db);
	} finally {
		close();
	}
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
	it('creates the database, applies migrations and leaves every table empty', () => {
		const cwd = tempDir();

		const { status, stdout } = runInit(cwd, ['--dev']);

		expect(status).toBe(0);
		expect(stdout).toMatch(/no content or seed rows/i);
		expect(stdout).not.toMatch(/group/i);
		expect(existsSync(devFile(cwd))).toBe(true);

		const { db, close } = openDatabase(devFile(cwd));
		expect(tableNames(db)).toContain('tours');
		expect(db.select().from(tours).all()).toEqual([]);
		expectEmptySchema(db);
		close();
	});
});

describe('a first prod init', () => {
	it('creates the configured prod database with an empty schema and no content', () => {
		const cwd = tempDir();

		const { status } = runInit(cwd, ['--prod'], { env: prodEnv(cwd) });

		expect(status).toBe(0);
		expect(existsSync(prodFile(cwd))).toBe(true);

		const { db, close } = openDatabase(prodFile(cwd));
		expectEmptySchema(db);
		close();
	});
});

describe('rerunning init over an installed database', () => {
	it('reruns over a fresh database without creating seed rows', () => {
		const cwd = tempDir();
		expect(runInit(cwd, ['--dev']).status).toBe(0);
		const before = snapshotOf(devFile(cwd));

		const { status, stdout } = runInit(cwd, ['--dev']);

		expect(status).toBe(0);
		expect(stdout).not.toMatch(/group/i);
		expect(snapshotOf(devFile(cwd))).toEqual(before);
		const { db, close } = openDatabase(devFile(cwd));
		expectEmptySchema(db);
		close();
	});

	it('changes no rows and destroys no content, accounts or progress', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const installed = openDatabase(devFile(cwd));
		addLearnerWithStates(installed.db, { telegramId: 6101, learned: true });
		installed.db
			.insert(accounts)
			.values({ telegramId: 6102, displayName: 'Second account', createdAt: 1 })
			.run();
		installed.db.insert(inviteAttempts).values({ telegramId: 6103, attemptedAt: 1 }).run();
		installed.close();
		const before = snapshotOf(devFile(cwd));

		const { status } = runInit(cwd, ['--dev']);

		expect(status).toBe(0);
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('leaves existing Tours untouched without duplicating or resetting HARTCO-2026', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const installed = openDatabase(devFile(cwd));
		installed.db
			.update(tours)
			.set({ name: 'Renamed HARTCO Tour' })
			.where(eq(tours.alias, 'HARTCO-2026'))
			.run();
		installed.close();
		const before = snapshotOf(devFile(cwd));

		const { status } = runInit(cwd, ['--dev']);

		expect(status).toBe(0);
		const after = snapshotOf(devFile(cwd));
		expect(after).toEqual(before);
		expect(after.tours).toEqual([
			{ id: 1, alias: 'HARTCO-2026', name: 'Renamed HARTCO Tour', adminTouched: false }
		]);
	});
});

describe('the empty-schema state after init', () => {
	it('completes Onboarding, returns an empty home and serves no cards', async () => {
		const cwd = tempDir();
		expect(runInit(cwd, ['--dev']).status).toBe(0);

		await expectEmptySchemaStateIsRunnable(devFile(cwd));
	});
});

describe('db:init --wipe on dev', () => {
	it('drops every user table including the migration journal and leaves only the migrated schema', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const seed = openDatabase(devFile(cwd));
		seed.db.run(sql.raw('CREATE TABLE wipe_sentinel (value text)'));
		seed.db.run(sql.raw("INSERT INTO wipe_sentinel (value) VALUES ('tracked')"));
		seed.db.run(
			sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (${'wipe-sentinel'}, ${0})`
		);
		seed.close();

		const { status, stdout } = runInit(cwd, ['--dev', '--wipe'], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).toMatch(/Wiped/);
		expect(stdout).toMatch(/empty schema/i);
		expect(stdout).not.toMatch(/group/i);
		expect(stdout).not.toMatch(/Type "prod" to proceed/);
		expect(existsSync(devFile(cwd))).toBe(true);

		const { db, close } = openDatabase(devFile(cwd));
		expectEmptySchema(db);
		const journal = db.get<{ count: number }>(
			sql`SELECT count(*) AS count FROM __drizzle_migrations`
		);
		expect(journal?.count).toBeGreaterThan(0);
		const journalSentinel = db.get<{ count: number }>(
			sql`SELECT count(*) AS count FROM __drizzle_migrations WHERE hash = ${'wipe-sentinel'}`
		);
		expect(journalSentinel?.count).toBe(0);
		close();

		expect(userTables(devFile(cwd))).not.toContain('wipe_sentinel');
		expect(userTables(devFile(cwd))).not.toContain('groups');
		expect(userTables(devFile(cwd))).not.toContain('group_sections');
	});

	it('is usable again: Onboarding works and the home is empty', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);

		expect(runInit(cwd, ['--dev', '--wipe'], { stdin: '' }).status).toBe(0);

		await expectEmptySchemaStateIsRunnable(devFile(cwd));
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
		expect(stdout).toMatch(/Field States: 4 \(2 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/Invite attempts: 1/);
		expect(stdout).toMatch(/Tours: 1/);
		expect(stdout).toMatch(/Sections: 5, Topics: 8, Milestones: 8, Fields: 48/);
		expect(stdout).not.toMatch(/group/i);
		expect(stdout).toMatch(/Type "prod" to proceed/);

		const { db, close } = openDatabase(prodFile(cwd));
		expectEmptySchema(db);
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

	it('an aborted wipe never migrates an existing but uninitialized database file', () => {
		const cwd = tempDir();
		writeFileSync(prodFile(cwd), '');
		const before = readFileSync(prodFile(cwd));

		const { status, stderr } = runInit(cwd, ['--prod', '--wipe'], {
			stdin: 'yes\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(readFileSync(prodFile(cwd))).toEqual(before);
	});

	it('a confirmed first boot wipes nothing and provisions the structure', () => {
		const cwd = tempDir();

		const { status, stdout } = runInit(cwd, ['--prod', '--wipe'], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Accounts: 0 \(0 learners, 0 admins\)/);
		expect(stdout).toMatch(/Tours: 0/);
		expect(stdout).toMatch(/Sections: 0, Topics: 0, Milestones: 0, Fields: 0/);
		expect(stdout).not.toMatch(/group/i);

		const { db, close } = openDatabase(prodFile(cwd));
		expectEmptySchema(db);
		close();
	});
});
