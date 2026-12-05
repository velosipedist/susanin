import {
	parseContentCliArgs,
	readContentFile,
	reportInvalidContent
} from '../content-cli';
import { databaseReadiness, openDatabase } from '../db';
import { databaseFileFor, INSTANCE_USAGE } from '../instance';
import { formatPipelineChecklist } from '../pipeline/checklist';
import {
	formatPersistReport,
	persistContent,
	PersistGroupsMissingError
} from './persist';

const USAGE = `Usage: pnpm tour:persist --dev|--prod --file <yaml>

${INSTANCE_USAGE}

Options:
  --file <yaml>     Content file to install; required, with no default
  --help            Show this message

Replaces the Tour's content with the file in one transaction: resets every
Field State, deletes Sections the file does not name with their Topics,
assignments and verdicts, upserts the file's Sections, and replaces their
Topics, Fields and Sides. An absent group key preserves the stored assignment,
an explicit group: null clears it and a present Group replaces it. Accounts,
Group memberships and invite attempts are kept. Groups A–E must already exist.
The command is deterministic: it calls no model and needs no network. Dev never
prompts. Real content stays in gitignored _local/; the YAML shape is specified
in docs/content-format.md.`;

async function main(argv: string[]): Promise<void> {
	const options = parseContentCliArgs(argv, USAGE, { requireFile: true });
	if (!options) return;

	const file = databaseFileFor(options.instance, process.env);
	const readiness = databaseReadiness(file);
	if (readiness.status !== 'ready') {
		const detail =
			readiness.status === 'missing'
				? `The ${options.instance} database does not exist at ${file}.`
				: `The ${options.instance} database is not initialized: ${readiness.reason}.`;
		console.error(
			formatPipelineChecklist({
				current: 'persist',
				missing: { step: 'db-init', detail },
				commands: { 'db-init': `pnpm db:init --${options.instance}` }
			})
		);
		process.exitCode = 1;
		return;
	}

	const loaded = readContentFile(options.filePath);
	if (loaded.status !== 'loaded') {
		if (loaded.status === 'missing') {
			console.error(`Content file not found at ${options.filePath}.`);
		} else {
			reportInvalidContent(options.filePath, loaded.error);
		}
		console.error('');
		console.error(
			formatPipelineChecklist({
				completed: ['db-init'],
				current: 'persist',
				missing: {
					step: 'parse-topics',
					detail: `the Content file at ${options.filePath} is ${
						loaded.status === 'missing' ? 'missing' : 'invalid'
					}`
				}
			})
		);
		process.exitCode = 1;
		return;
	}

	const { db, close } = openDatabase(file);
	try {
		const report = persistContent({ db, content: loaded.content });
		console.log(formatPersistReport(report));
		console.log('');
		console.log(
			formatPipelineChecklist({ completed: ['db-init', 'parse-topics', 'persist'] })
		);
	} catch (error) {
		if (error instanceof PersistGroupsMissingError) {
			console.error(
				formatPipelineChecklist({
					current: 'persist',
					missing: { step: 'db-init', detail: error.message },
					commands: { 'db-init': `pnpm db:init --${options.instance}` }
				})
			);
			process.exitCode = 1;
			return;
		}
		throw error;
	} finally {
		close();
	}
}

void main(process.argv.slice(2));
