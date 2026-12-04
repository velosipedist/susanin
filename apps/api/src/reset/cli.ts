import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { confirmTypedProd } from '../confirm';
import { openDatabase } from '../db';
import { ContentFormatError, parseContent, type ContentFile } from '../import/content';
import { formatImportReport, importContent } from '../import/import-content';
import {
	databaseFileFor,
	instanceFromArgv,
	INSTANCE_REQUIRED_MESSAGE,
	type Instance
} from '../instance';
import {
	destructionCounts,
	formatDestructionSummary,
	wipeToGroups,
	type DestructionCounts
} from './reset';

const DEFAULT_CONTENT_FILE = fileURLToPath(
	new URL('../../../../_local/content.yaml', import.meta.url)
);

type CliOptions = {
	instance: Instance;
	filePath: string;
};

const USAGE = `Usage: pnpm db:reset --dev|--prod [options]

Instances (exactly one is required):
  --dev              Local dev database: data/susanin-dev.db under apps/api
  --prod             Prod database: DATABASE_FILE, or data/susanin-prod.db

Options:
  --file <path>      YAML content file (default: _local/content.yaml at the repo root)
  --help             Show this message

Wipes every Account, Field State, Group membership, invite attempt, Section,
Topic and Field, keeps and ensures the five Groups A–E, then imports the
content file. A missing file is a warning: the Groups-only database is still
runnable. Dev never prompts; on prod, type "prod" to confirm the exact
destruction counts. The YAML shape is specified in docs/content-format.md.`;

async function main(argv: string[]): Promise<void> {
	let options: CliOptions;
	try {
		options = parseArgs(argv);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error('');
		console.error(USAGE);
		process.exitCode = 1;
		return;
	}

	const file = databaseFileFor(options.instance, process.env);

	if (options.instance === 'prod') {
		const confirmed = await confirmTypedProd(
			formatDestructionSummary(prodDestructionCounts(file))
		);
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	}

	const { db, close } = openDatabase(file);
	try {
		wipeToGroups(db);
		console.log(`Reset the ${options.instance} database to the five Groups A–E.`);

		// Content import runs unconditionally after the wipe; a missing file is
		// a warning, and the Groups-only database stays runnable.
		let text: string;
		try {
			text = readFileSync(options.filePath, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				console.warn(`Warning: content file not found at ${options.filePath}; nothing was imported.`);
				return;
			}
			throw error;
		}

		let content: ContentFile;
		try {
			content = parseContent(text);
		} catch (error) {
			if (error instanceof ContentFormatError) {
				console.error(`Invalid content file ${options.filePath}:`);
				console.error(error.message);
				process.exitCode = 1;
				return;
			}
			throw error;
		}

		const report = importContent({ db, content, resetProgress: false });
		console.log(formatImportReport(report));
	} finally {
		close();
	}
}

/**
 * Counts what a prod reset would destroy without creating a missing database:
 * an empty in-memory database gives the same zero counts, so an aborted first
 * boot leaves no file behind.
 */
function prodDestructionCounts(file: string): DestructionCounts {
	const { db, close } = openDatabase(existsSync(file) ? file : ':memory:');
	try {
		return destructionCounts(db);
	} finally {
		close();
	}
}

function parseArgs(argv: string[]): CliOptions {
	if (argv.includes('--help')) {
		console.log(USAGE);
		process.exit(0);
	}

	const instance = instanceFromArgv(argv);
	if (!instance) {
		throw new Error(INSTANCE_REQUIRED_MESSAGE);
	}

	const options: CliOptions = {
		instance,
		filePath: DEFAULT_CONTENT_FILE
	};

	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];

		switch (argument) {
			case '--dev':
			case '--prod':
				// Already consumed by instanceFromArgv above.
				break;
			case '--file':
				options.filePath = nextValue(argv, ++index, '--file');
				break;
			default:
				throw new Error(`Unknown argument: ${argument}`);
		}
	}

	return options;
}

function nextValue(argv: string[], index: number, flag: string): string {
	const value = argv[index];
	if (!value || value.startsWith('--')) {
		throw new Error(`${flag} needs a path.`);
	}
	return value;
}

main(process.argv.slice(2));
