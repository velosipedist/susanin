import { confirmTypedProd } from '../confirm';
import {
	databaseNotReadyDetail,
	parseInstanceFileCliArgs,
	readContentFile,
	reportInvalidContent
} from '../content-cli';
import { databaseReadiness, openDatabase, withExistingDatabase } from '../db';
import { databaseFileFor, INSTANCE_USAGE, type Instance } from '../instance';
import { formatPipelineChecklist } from '../pipeline/checklist';
import {
	formatPersistReport,
	formatPersistSummary,
	persistContent,
	persistCounts
} from './persist';

const USAGE = `Usage: pnpm tour:persist --dev|--prod --file <yaml>

${INSTANCE_USAGE}

Options:
  --file <yaml>     Content file to install; required, with no default
  --help            Show this message

Replaces the named Tour's content with the file in one transaction. The Tour is
upserted by tour_alias: changing only name renames it, while a different alias
creates a new Tour and leaves the old one intact. It resets only that Tour's
Field States, deletes that Tour's Sections absent from the file with their
Topics, Milestones and verdicts, upserts the file's Sections, and replaces
their Topics, Milestones, Fields and Sides. Other Tours, Accounts, invite
attempts, Quizzes and quiz progress are kept. The command is deterministic: it
calls no model and needs no network. Dev never prompts. On prod it names the
Tour and shows the exact progress and content counts it will destroy or
replace, and requires typing
"prod"; any other answer or EOF aborts nonzero with nothing written. There is
no admin-touched guard and no Tour delete command. Real content stays in
gitignored _local/. The Content YAML is validated against the shape specified
in docs/content-format.md before anything is written.`;

async function main(argv: string[]): Promise<void> {
	const options = parseInstanceFileCliArgs(argv, USAGE, 'Content');
	if (!options) return;

	const file = databaseFileFor(options.instance, process.env);
	const readiness = databaseReadiness(file);
	if (readiness.status !== 'ready') {
		reportDbInitRequired(
			options.instance,
			databaseNotReadyDetail(options.instance, file, readiness)
		);
		return;
	}

	const loaded = readContentFile(options.filePath);
	if (loaded.status !== 'loaded') {
		if (loaded.status === 'missing') {
			console.error(`Content file not found at ${options.filePath}.`);
		} else {
			reportInvalidContent(options.filePath, loaded.error);
		}
		console.error(
			'Validate the Content YAML against docs/content-format.md, then run ' +
				`pnpm tour:persist --${options.instance} --file ${options.filePath}.`
		);
		console.error(
			`Check it offline first with: pnpm tour:persist:validate --file ${options.filePath}`
		);
		console.error('');
		console.error(formatPipelineChecklist({ completed: ['db-init'], current: 'persist' }));
		process.exitCode = 1;
		return;
	}

	if (options.instance === 'prod') {
		const counts = withExistingDatabase(file, (db) => persistCounts(db, loaded.content));
		const confirmed = await confirmTypedProd(
			formatPersistSummary(counts, loaded.content)
		);
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	}

	const { db, close } = openDatabase(file);
	try {
		const report = persistContent({ db, content: loaded.content });
		console.log(formatPersistReport(report));
		console.log('');
		console.log(formatPipelineChecklist({ completed: ['db-init', 'persist'] }));
	} finally {
		close();
	}
}

/** Marks db:init as the missing prerequisite and points at the instance-specific command. */
function reportDbInitRequired(instance: Instance, detail: string): void {
	console.error(
		formatPipelineChecklist({
			current: 'persist',
			missing: { step: 'db-init', detail },
			commands: { 'db-init': `pnpm db:init --${instance}` }
		})
	);
	process.exitCode = 1;
}

void main(process.argv.slice(2));
