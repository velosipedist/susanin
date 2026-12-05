import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GROUPS } from '@susanin/shared';
import { createApp } from '../src/app';
import { openDatabase } from '../src/db';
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
import {
	addLearnerWithStates,
	devFile,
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

function expectGroupsOnly(db: ReturnType<typeof openDatabase>['db']): void {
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

	it('shows the instance vocabulary in --help', () => {
		const { status, stdout } = runInit(tempDir(), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toMatch(/Usage: pnpm db:init --dev\|--prod/);
		expect(stdout).toMatch(/--dev\/--prod|--dev or --prod|--dev\|--prod/);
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
	});
});
