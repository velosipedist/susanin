import { existsSync } from 'node:fs';
import { confirmTypedProd } from '../confirm';
import { openDatabase } from '../db';
import { ensureGroups } from '../db/groups';
import {
	databaseFileFor,
	INSTANCE_FLAGS,
	INSTANCE_REQUIRED_MESSAGE,
	INSTANCE_USAGE,
	instanceFromArgv,
	type Instance
} from '../instance';
import { formatWipeSummary, wipeCounts, wipeDatabase, type WipeCounts } from './wipe';

const USAGE = `Usage: pnpm db:init --dev|--prod [--wipe]

${INSTANCE_USAGE}

Creates the database and schema if missing, applies every committed migration,
and ensures the five Groups A–E. It installs no Tour content: no Sections,
Topics, Fields or group→section assignments are created or imported. Rerunning
is additive and idempotent.

Options:
  --wipe             Drop every user table, including the migration journal,
                     re-run the migrations and recreate only Groups A–E. Dev
                     never prompts; on prod, type "prod" to confirm the exact
                     destruction counts.
  --help             Show this message`;

type InitOptions = { instance: Instance; wipe: boolean };

/** Reads exactly one instance flag and an optional --wipe; --help prints usage. */
function parseInitArgs(argv: string[]): InitOptions | null {
	if (argv.includes('--help')) {
		console.log(USAGE);
		process.exit(0);
	}

	try {
		const instance = instanceFromArgv(argv);
		const unknown = argv.find(
			(argument) => argument !== '--wipe' && !INSTANCE_FLAGS.includes(argument)
		);
		if (unknown) {
			throw new Error(`Unknown argument: ${unknown}`);
		}
		if (!instance) {
			throw new Error(INSTANCE_REQUIRED_MESSAGE);
		}
		return { instance, wipe: argv.includes('--wipe') };
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error('');
		console.error(USAGE);
		process.exitCode = 1;
		return null;
	}
}

async function main(argv: string[]): Promise<void> {
	const options = parseInitArgs(argv);
	if (!options) return;

	const file = databaseFileFor(options.instance, process.env);

	if (options.wipe && options.instance === 'prod') {
		const confirmed = await confirmTypedProd(formatWipeSummary(prodWipeCounts(file)));
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	}

	const { db, close } = openDatabase(file);
	try {
		if (options.wipe) {
			wipeDatabase(db);
			console.log(`Wiped the ${options.instance} database and re-ran every committed migration.`);
		}
		ensureGroups(db);
		if (options.wipe) {
			console.log(
				'Recreated the schema with only Groups A–E; no content, accounts or progress remains.'
			);
		} else {
			console.log(`Initialized the ${options.instance} database: ${file}`);
			console.log(
				'Applied every committed migration and ensured Groups A–E; no content was installed.'
			);
		}
	} finally {
		close();
	}
}

/**
 * Counts what a prod wipe would destroy without creating a missing database:
 * an empty in-memory database gives the same zero counts, so an aborted first
 * boot leaves no file behind.
 */
function prodWipeCounts(file: string): WipeCounts {
	const { db, close } = openDatabase(existsSync(file) ? file : ':memory:');
	try {
		return wipeCounts(db);
	} finally {
		close();
	}
}

main(process.argv.slice(2));
