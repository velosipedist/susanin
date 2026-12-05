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

const USAGE = `Usage: pnpm db:init --dev|--prod

${INSTANCE_USAGE}

Creates the database and schema if missing, applies every committed migration,
and ensures the five Groups A–E. It installs no Tour content: no Sections,
Topics, Fields or group→section assignments are created or imported. Rerunning
is additive and idempotent.

Options:
  --help             Show this message`;

/** Reads exactly one instance flag; --help prints usage; anything else is an error. */
function parseInitArgs(argv: string[]): Instance | null {
	if (argv.includes('--help')) {
		console.log(USAGE);
		process.exit(0);
	}

	try {
		const instance = instanceFromArgv(argv);
		if (!instance) {
			const unknown = argv.find((argument) => !INSTANCE_FLAGS.includes(argument));
			throw new Error(unknown ? `Unknown argument: ${unknown}` : INSTANCE_REQUIRED_MESSAGE);
		}

		for (const argument of argv) {
			if (!INSTANCE_FLAGS.includes(argument)) {
				throw new Error(`Unknown argument: ${argument}`);
			}
		}

		return instance;
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error('');
		console.error(USAGE);
		process.exitCode = 1;
		return null;
	}
}

function main(argv: string[]): void {
	const instance = parseInitArgs(argv);
	if (!instance) return;

	const file = databaseFileFor(instance, process.env);
	const { db, close } = openDatabase(file);
	try {
		ensureGroups(db);
		console.log(`Initialized the ${instance} database: ${file}`);
		console.log('Applied every committed migration and ensured Groups A–E; no content was installed.');
	} finally {
		close();
	}
}

main(process.argv.slice(2));
