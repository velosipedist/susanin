import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { openDatabase } from '../src/db';
import { accounts } from '../src/db/schema';
import { databaseFileFor, instanceFromArgv, resolveInstance } from '../src/instance';

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), 'susanin-instance-'));
}

const requiredEnv = {
	SESSION_SECRET: 'test-session-secret',
	TELEGRAM_BOT_TOKEN: '123456:test-bot-token',
	BOT_API_SECRET: 'test-bot-secret',
	INVITE_CODE: 'susanin-test'
};

describe('choosing the instance', () => {
	it('reads --dev and --prod, and nothing else is an instance flag', () => {
		expect(instanceFromArgv(['--dev'])).toBe('dev');
		expect(instanceFromArgv(['--prod'])).toBe('prod');
		expect(instanceFromArgv(['--dev', '--with-ssh-tunnel'])).toBe('dev');
		expect(instanceFromArgv([])).toBeNull();
		expect(instanceFromArgv(['--brief', 'x'])).toBeNull();
	});

	it('rejects doubled and conflicting instance flags', () => {
		for (const argv of [['--dev', '--dev'], ['--prod', '--prod'], ['--dev', '--prod']]) {
			expect(() => instanceFromArgv(argv)).toThrow(/exactly one of --dev or --prod/);
		}
	});

	it('prefers the flag over SUSANIN_INSTANCE and accepts the env alone', () => {
		expect(resolveInstance(['--dev'], { SUSANIN_INSTANCE: 'prod' })).toBe('dev');
		expect(resolveInstance([], { SUSANIN_INSTANCE: 'prod' })).toBe('prod');
		expect(resolveInstance([], { SUSANIN_INSTANCE: 'dev' })).toBe('dev');
	});

	it('requires an instance and names both ways to supply it', () => {
		expect(() => resolveInstance([], {})).toThrow(
			/instance is required.*--dev or --prod.*SUSANIN_INSTANCE/
		);
	});

	it('rejects an invalid SUSANIN_INSTANCE value', () => {
		expect(() => resolveInstance([], { SUSANIN_INSTANCE: 'staging' })).toThrow(
			/SUSANIN_INSTANCE must be dev or prod/
		);
	});
});

describe('resolving the database file', () => {
	it('dev is the fixed local path and ignores DATABASE_FILE', () => {
		const cwd = tempDir();

		expect(databaseFileFor('dev', { DATABASE_FILE: '/elsewhere/prod.db' }, cwd)).toBe(
			join(cwd, 'data', 'susanin-dev.db')
		);
	});

	it('prod defaults to the conventional prod path under data/', () => {
		const cwd = tempDir();

		expect(databaseFileFor('prod', {}, cwd)).toBe(join(cwd, 'data', 'susanin-prod.db'));
	});

	it('prod honours DATABASE_FILE, the VPS override', () => {
		const cwd = tempDir();

		expect(databaseFileFor('prod', { DATABASE_FILE: '/var/lib/susanin/susanin.db' }, cwd)).toBe(
			'/var/lib/susanin/susanin.db'
		);
		expect(databaseFileFor('prod', { DATABASE_FILE: './data/other.db' }, cwd)).toBe(
			join(cwd, 'data', 'other.db')
		);
	});
});

describe('adopting the pre-instance local database', () => {
	it('renames the legacy file to dev without losing work', () => {
		const cwd = tempDir();
		mkdirSync(join(cwd, 'data'));
		const legacy = join(cwd, 'data', 'susanin.db');
		const first = openDatabase(legacy);
		first.db
			.insert(accounts)
			.values({ telegramId: 777, displayName: 'Kept', createdAt: 1 })
			.run();
		first.close();

		const file = databaseFileFor('dev', {}, cwd);

		expect(file).toBe(join(cwd, 'data', 'susanin-dev.db'));
		expect(existsSync(legacy)).toBe(false);
		const second = openDatabase(file);
		expect(second.db.select().from(accounts).all()).toEqual([
			expect.objectContaining({ telegramId: 777, displayName: 'Kept' })
		]);
		second.close();
	});

	it('moves WAL sidecars along with the legacy file', () => {
		const cwd = tempDir();
		mkdirSync(join(cwd, 'data'));
		writeFileSync(join(cwd, 'data', 'susanin.db'), 'main');
		writeFileSync(join(cwd, 'data', 'susanin.db-wal'), 'wal');
		writeFileSync(join(cwd, 'data', 'susanin.db-shm'), 'shm');

		databaseFileFor('dev', {}, cwd);

		expect(readFileSync(join(cwd, 'data', 'susanin-dev.db'), 'utf8')).toBe('main');
		expect(readFileSync(join(cwd, 'data', 'susanin-dev.db-wal'), 'utf8')).toBe('wal');
		expect(readFileSync(join(cwd, 'data', 'susanin-dev.db-shm'), 'utf8')).toBe('shm');
		expect(existsSync(join(cwd, 'data', 'susanin.db'))).toBe(false);
	});

	it('never overwrites an existing dev file', () => {
		const cwd = tempDir();
		mkdirSync(join(cwd, 'data'));
		writeFileSync(join(cwd, 'data', 'susanin.db'), 'legacy');
		writeFileSync(join(cwd, 'data', 'susanin-dev.db'), 'current');

		databaseFileFor('dev', {}, cwd);

		expect(readFileSync(join(cwd, 'data', 'susanin-dev.db'), 'utf8')).toBe('current');
		expect(readFileSync(join(cwd, 'data', 'susanin.db'), 'utf8')).toBe('legacy');
	});

	it('is a no-op when there is nothing to adopt', () => {
		const cwd = tempDir();

		const file = databaseFileFor('dev', {}, cwd);

		expect(file).toBe(join(cwd, 'data', 'susanin-dev.db'));
		expect(existsSync(file)).toBe(false);
	});
});

describe('loadConfig instance wiring', () => {
	it('resolves the dev database from the flag', () => {
		const cwd = tempDir();

		const config = loadConfig(requiredEnv, ['--dev'], cwd);

		expect(config.instance).toBe('dev');
		expect(config.databaseFile).toBe(join(cwd, 'data', 'susanin-dev.db'));
	});

	it('ignores DATABASE_FILE for dev', () => {
		const cwd = tempDir();

		const config = loadConfig({ ...requiredEnv, DATABASE_FILE: '/elsewhere.db' }, ['--dev'], cwd);

		expect(config.databaseFile).toBe(join(cwd, 'data', 'susanin-dev.db'));
	});

	it('accepts the instance from the environment for a service manager', () => {
		const cwd = tempDir();

		const config = loadConfig({ ...requiredEnv, SUSANIN_INSTANCE: 'prod' }, [], cwd);

		expect(config.instance).toBe('prod');
		expect(config.databaseFile).toBe(join(cwd, 'data', 'susanin-prod.db'));
	});

	it('honours DATABASE_FILE for prod', () => {
		const cwd = tempDir();

		const config = loadConfig(
			{ ...requiredEnv, SUSANIN_INSTANCE: 'prod', DATABASE_FILE: '/var/lib/susanin.db' },
			[],
			cwd
		);

		expect(config.databaseFile).toBe('/var/lib/susanin.db');
	});

	it('refuses to start without an instance', () => {
		expect(() => loadConfig(requiredEnv, [], tempDir())).toThrow(/instance is required/);
	});
});

/** Runs an api entry point as a real subprocess; only error paths are safe here. */
function runApiScript(
	script: string,
	args: string[],
	env: NodeJS.ProcessEnv = {}
): { status: number | null; stdout: string; stderr: string } {
	const base = { ...process.env };
	delete base.SUSANIN_INSTANCE;
	delete base.DATABASE_FILE;
	const merged = { ...base, ...env };
	const result = spawnSync(process.execPath, ['--import', 'tsx', script, ...args], {
		cwd: process.cwd(),
		encoding: 'utf8',
		timeout: 20_000,
		env: merged
	});
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('the API process boundary', () => {
	it('exits nonzero and names the flag when no instance is supplied', () => {
		const { status, stderr } = runApiScript('src/server.ts', [], requiredEnv);

		expect(status).toBe(1);
		expect(stderr).toMatch(/instance is required.*--dev or --prod/);
	});

	it('exits nonzero on an invalid SUSANIN_INSTANCE', () => {
		const { status, stderr } = runApiScript('src/server.ts', [], {
			...requiredEnv,
			SUSANIN_INSTANCE: 'staging'
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/SUSANIN_INSTANCE must be dev or prod/);
	});
});

describe('the import CLI process boundary', () => {
	it('exits nonzero with usage when no instance is supplied', () => {
		const { status, stderr } = runApiScript('src/import/cli.ts', []);

		expect(status).toBe(1);
		expect(stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(stderr).toMatch(/Usage: pnpm import:content --dev\|--prod/);
	});

	it('rejects doubled and conflicting instance flags', () => {
		for (const args of [['--dev', '--dev'], ['--dev', '--prod']]) {
			const { status, stderr } = runApiScript('src/import/cli.ts', args);
			expect(status).toBe(1);
			expect(stderr).toMatch(/exactly one of --dev or --prod/);
		}
	});

	it('no longer accepts a --db override; the instance owns the database', () => {
		const { status, stderr } = runApiScript('src/import/cli.ts', ['--dev', '--db', 'x.db']);

		expect(status).toBe(1);
		expect(stderr).toMatch(/Unknown argument: --db/);
	});

	it('shows the instance vocabulary in --help', () => {
		const { status, stdout } = runApiScript('src/import/cli.ts', ['--help']);

		expect(status).toBe(0);
		expect(stdout).toMatch(/--dev\|--prod/);
	});
});
