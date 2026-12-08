import { existsSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';

/** The two named database instances: dev is purgeable, prod is deployable. */
export type Instance = 'dev' | 'prod';

/** How a service manager (systemd) supplies the instance without a flag. */
export const INSTANCE_ENV = 'SUSANIN_INSTANCE';

export const INSTANCE_REQUIRED_MESSAGE = 'An instance is required: pass --dev or --prod.';

/** The instance flags themselves; exactly one must be chosen. */
export const INSTANCE_FLAGS: readonly string[] = ['--dev', '--prod'];

/** The instance vocabulary, shared by every CLI's usage text. */
export const INSTANCE_USAGE = `Instances (exactly one is required):
  --dev              Local dev database: data/susanin-dev.db under apps/api
  --prod             Prod database: DATABASE_FILE, or data/susanin-prod.db`;

const DEV_DATABASE_FILE = 'data/susanin-dev.db';
const PROD_DATABASE_FILE = 'data/susanin-prod.db';
const LEGACY_DATABASE_FILE = 'data/susanin.db';

/**
 * Reads the instance flag from argv; null when absent. Doubled or conflicting
 * flags are an error: exactly one of --dev or --prod must be chosen.
 */
export function instanceFromArgv(argv: readonly string[]): Instance | null {
	const flags = argv.filter((arg) => INSTANCE_FLAGS.includes(arg));
	if (flags.length > 1) {
		throw new Error(`Pass exactly one of --dev or --prod, got: ${flags.join(' ')}.`);
	}
	if (flags.length === 0) return null;
	return flags[0] === '--dev' ? 'dev' : 'prod';
}

/** The instance from the flag, or from SUSANIN_INSTANCE; neither is an error. */
export function resolveInstance(argv: readonly string[], env: NodeJS.ProcessEnv): Instance {
	const flagged = instanceFromArgv(argv);
	if (flagged) return flagged;

	const fromEnv = env[INSTANCE_ENV]?.trim();
	if (fromEnv === 'dev' || fromEnv === 'prod') return fromEnv;
	if (fromEnv) {
		throw new Error(`${INSTANCE_ENV} must be dev or prod, got ${JSON.stringify(fromEnv)}.`);
	}
	throw new Error(`${INSTANCE_REQUIRED_MESSAGE} Or set ${INSTANCE_ENV}=dev|prod instead.`);
}

/**
 * The database file for an instance, resolved against the api package working
 * directory. Dev is the fixed local path and ignores DATABASE_FILE; prod
 * honours DATABASE_FILE (the VPS override, ADR 0004) and otherwise uses the
 * conventional prod path. The first dev use adopts the pre-instance local
 * file by renaming it, so no current work is lost.
 */
export function databaseFileFor(
	instance: Instance,
	env: NodeJS.ProcessEnv,
	cwd: string = process.cwd()
): string {
	if (instance === 'dev') {
		adoptLegacyDatabase(cwd);
		return resolve(cwd, DEV_DATABASE_FILE);
	}
	return resolve(cwd, env.DATABASE_FILE?.trim() || PROD_DATABASE_FILE);
}

/** One-time adoption of the old single-instance file as the dev instance. */
function adoptLegacyDatabase(cwd: string): void {
	const legacy = resolve(cwd, LEGACY_DATABASE_FILE);
	const dev = resolve(cwd, DEV_DATABASE_FILE);
	if (!existsSync(legacy) || existsSync(dev)) return;

	renameSync(legacy, dev);
	for (const suffix of ['-wal', '-shm']) {
		if (existsSync(legacy + suffix)) {
			renameSync(legacy + suffix, dev + suffix);
		}
	}
}
