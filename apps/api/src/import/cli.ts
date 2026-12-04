import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { confirmTypedProd } from '../confirm';
import { openDatabase, type SusaninDatabase } from '../db';
import {
	databaseFileFor,
	instanceFromArgv,
	INSTANCE_REQUIRED_MESSAGE,
	type Instance
} from '../instance';
import { ContentFormatError, parseContent, type ContentFile } from './content';
import {
	formatImportReport,
	GroupsMissingError,
	ImportBlockedError,
	importContent,
	progressCounts
} from './import-content';

const DEFAULT_CONTENT_FILE = fileURLToPath(
	new URL('../../../../_local/content.yaml', import.meta.url)
);

type CliOptions = {
	instance: Instance;
	filePath: string;
	resetProgress: boolean;
};

const USAGE = `Usage: pnpm import:content --dev|--prod [options]

Instances (exactly one is required):
  --dev              Local dev database: data/susanin-dev.db under apps/api
  --prod             Prod database: DATABASE_FILE, or data/susanin-prod.db

Options:
  --file <path>      YAML content file (default: _local/content.yaml at the repo root)
  --reset-progress   Wipe every Field State first; Accounts and Group memberships are kept
  --help             Show this message

The file is the source of truth: re-import overwrites admin edits. Groups must
already exist; import never creates them. On prod, --reset-progress asks you to
type "prod" before wiping verdicts. Real content stays in gitignored _local/.
The YAML shape is specified in docs/content-format.md.`;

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

	const { db, close } = openDatabase(databaseFileFor(options.instance, process.env));
	try {
		if (options.resetProgress && options.instance === 'prod') {
			const confirmed = await confirmProdReset(db);
			if (!confirmed) {
				console.error('Aborted: nothing was changed.');
				process.exitCode = 1;
				return;
			}
		}

		const report = importContent({ db, content, resetProgress: options.resetProgress });
		console.log(formatImportReport(report));
	} catch (error) {
		if (error instanceof ImportBlockedError || error instanceof GroupsMissingError) {
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	} finally {
		close();
	}
}

/**
 * Shows the exact progress a prod --reset-progress would destroy and asks for
 * the typed confirmation. With no progress there is nothing to confirm.
 */
async function confirmProdReset(db: SusaninDatabase): Promise<boolean> {
	const counts = progressCounts(db);
	if (counts.total === 0) return true;
	return confirmTypedProd(
		'--reset-progress will wipe learner progress on the prod database:\n' +
			`  Field States: ${counts.total} (${counts.learned} learned, ${counts.unlearned} unlearned) across ${counts.accounts} account(s).\n` +
			'Accounts and Group memberships are kept; content is replaced from the file.'
	);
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
		filePath: DEFAULT_CONTENT_FILE,
		resetProgress: false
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
			case '--reset-progress':
				options.resetProgress = true;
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
