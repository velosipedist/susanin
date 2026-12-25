import { confirmTypedProd } from '../confirm';
import {
	exitOnHelp,
	rejectUnexpectedArgument,
	reportUsageError
} from '../content-cli';
import { databaseReadiness, openDatabase, withExistingDatabase } from '../db';
import {
	databaseFileFor,
	INSTANCE_FLAGS,
	INSTANCE_REQUIRED_MESSAGE,
	INSTANCE_USAGE,
	instanceFromArgv,
	type Instance
} from '../instance';
import {
	formatProgressResetReport,
	formatProgressResetSummary,
	progressResetCounts,
	resetProgress
} from './reset';

const USAGE = `Usage: pnpm tour:progress:reset --dev|--prod

${INSTANCE_USAGE}

Deletes every Field State for every Account and Tour in the selected instance.
Tours and their content (Sections, Topics, Milestones, Fields and Sides),
Accounts, invite attempts, Quizzes, quiz progress and Admin-touched flags are
kept. The command accepts no Tour argument and takes no file.

Dev never prompts. On prod it prints the exact destruction counts — Field
States split learned/unlearned, affected Accounts and affected Tours — and
requires typing "prod" in an interactive terminal; any other answer, EOF or
non-interactive input aborts nonzero with nothing changed.

Options:
  --help            Show this message`;

type ProgressResetOptions = { instance: Instance };

/** Reads exactly one instance flag and no other argument; --help prints usage. */
function parseArgs(argv: string[]): ProgressResetOptions | null {
	exitOnHelp(argv, USAGE);

	try {
		const instance = instanceFromArgv(argv);
		for (const argument of argv) {
			if (INSTANCE_FLAGS.includes(argument)) continue;
			rejectUnexpectedArgument(argument);
		}
		if (!instance) {
			throw new Error(INSTANCE_REQUIRED_MESSAGE);
		}
		return { instance };
	} catch (error) {
		reportUsageError(error, USAGE);
		return null;
	}
}

async function main(argv: string[]): Promise<void> {
	const options = parseArgs(argv);
	if (!options) return;

	const file = databaseFileFor(options.instance, process.env);
	const readiness = databaseReadiness(file);
	if (readiness.status !== 'ready') {
		const detail =
			readiness.status === 'missing'
				? `The ${options.instance} database does not exist at ${file}.`
				: `The ${options.instance} database is not initialized: ${readiness.reason}.`;
		console.error(detail);
		console.error(`Run pnpm db:init --${options.instance} first.`);
		process.exitCode = 1;
		return;
	}

	if (options.instance === 'prod') {
		const counts = withExistingDatabase(file, progressResetCounts);
		const summary = formatProgressResetSummary(counts);
		let confirmed = false;
		if (process.stdin.isTTY) {
			confirmed = await confirmTypedProd(summary);
		} else {
			console.log(summary);
			console.log('This confirmation requires an interactive terminal.');
		}
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	}

	const { db, close } = openDatabase(file);
	try {
		const counts = resetProgress(db);
		console.log(formatProgressResetReport(counts, options.instance));
	} finally {
		close();
	}
}

void main(process.argv.slice(2));
