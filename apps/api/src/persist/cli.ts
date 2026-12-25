import { confirmAdminTouchedTour, confirmTypedProd } from '../confirm';
import {
	databaseNotReadyDetail,
	parseInstanceFileCliArgs,
	readContentFile,
	reportContentLoadFailure
} from '../content-cli';
import { databaseReadiness, openDatabase, withExistingDatabase } from '../db';
import { databaseFileFor, INSTANCE_USAGE, type Instance } from '../instance';
import { formatPipelineChecklist } from '../pipeline/checklist';
import {
	formatPersistReport,
	formatPersistSummary,
	isTourAdminTouched,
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
calls no model and needs no network. Dev never prompts for a Tour that is not
Admin-touched. On prod it names the Tour and shows the exact progress and
content counts it will destroy or replace, and requires typing "prod" in an
interactive terminal; any other answer, EOF or non-interactive input aborts
nonzero with nothing written. When the Tour is Admin-touched (its admin_touched
flag is set), persist writes nothing until the operator types the exact Tour
Alias in an interactive terminal, on dev and prod; prod also still requires
typing "prod". Both confirmations must pass, and a confirmed persist clears the
flag in the same transaction. There is no Tour delete command. Real content
stays in gitignored _local/. The Content YAML is validated against the shape
specified in docs/content-format.md before anything is written.`;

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
		reportContentLoadFailure(options.filePath, loaded);
		console.error(
			'Validate the Content YAML against docs/content-format.md, then run ' +
				`pnpm tour:persist --${options.instance} --file ${options.filePath}.`
		);
		console.error(
			`Check it offline first with: pnpm tour:persist:validate --file ${options.filePath}`
		);
		console.error('');
		console.error(formatPipelineChecklist({ completed: ['db-init'], current: 'persist' }));
		return;
	}

	const { adminTouched, prodSummary } = withExistingDatabase(file, (db) => {
		const prodSummary =
			options.instance === 'prod'
				? formatPersistSummary(persistCounts(db, loaded.content), loaded.content)
				: undefined;
		return { adminTouched: isTourAdminTouched(db, loaded.content.tour_alias), prodSummary };
	});

	let confirmed = true;
	if (adminTouched) {
		confirmed = await confirmAdminTouchedTour({
			name: loaded.content.name,
			alias: loaded.content.tour_alias,
			prodSummary
		});
	} else if (prodSummary !== undefined) {
		confirmed = await confirmProdPersist(prodSummary);
	}
	if (!confirmed) {
		console.error('Aborted: nothing was changed.');
		process.exitCode = 1;
		return;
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

/** On prod, shows the exact destruction counts and requires typing "prod" in a TTY. */
async function confirmProdPersist(summary: string): Promise<boolean> {
	if (!process.stdin.isTTY) {
		console.log(summary);
		console.log('This confirmation requires an interactive terminal.');
		return false;
	}
	return confirmTypedProd(summary);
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
