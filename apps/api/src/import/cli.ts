import { confirmTypedProd } from '../confirm';
import {
	FILE_OPTION_USAGE,
	INSTANCE_USAGE,
	loadContentFile,
	parseContentCliArgs,
	type ContentCliOptions
} from '../content-cli';
import { openDatabase, type SusaninDatabase } from '../db';
import { databaseFileFor } from '../instance';
import {
	formatImportReport,
	GroupsMissingError,
	ImportBlockedError,
	importContent,
	progressCounts
} from './import-content';

const USAGE = `Usage: pnpm import:content --dev|--prod [options]

${INSTANCE_USAGE}

Options:
${FILE_OPTION_USAGE}
  --reset-progress   Wipe every Field State first; Accounts and Group memberships are kept
  --help             Show this message

The file is the source of truth: re-import overwrites admin edits. Groups must
already exist; import never creates them. On prod, --reset-progress asks you to
type "prod" before wiping verdicts. Real content stays in gitignored _local/.
The YAML shape is specified in docs/content-format.md.`;

async function main(argv: string[]): Promise<void> {
	let options: ContentCliOptions;
	try {
		options = parseContentCliArgs(argv, USAGE, ['--reset-progress']);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error('');
		console.error(USAGE);
		process.exitCode = 1;
		return;
	}
	const resetProgress = options.flags.has('--reset-progress');

	const loaded = loadContentFile(options.filePath);
	if (loaded.status === 'missing') return;
	if (loaded.status === 'invalid') {
		process.exitCode = 1;
		return;
	}

	const { db, close } = openDatabase(databaseFileFor(options.instance, process.env));
	try {
		if (resetProgress && options.instance === 'prod') {
			const confirmed = await confirmProdReset(db);
			if (!confirmed) {
				console.error('Aborted: nothing was changed.');
				process.exitCode = 1;
				return;
			}
		}

		const report = importContent({ db, content: loaded.content, resetProgress });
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

main(process.argv.slice(2));
