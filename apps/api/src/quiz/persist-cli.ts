import { confirmTypedProd } from '../confirm';
import { exitOnHelp, nextValue, reportUsageError } from '../content-cli';
import { databaseReadiness, openDatabase, withExistingDatabase } from '../db';
import {
	databaseFileFor,
	INSTANCE_FLAGS,
	INSTANCE_REQUIRED_MESSAGE,
	INSTANCE_USAGE,
	instanceFromArgv,
	type Instance
} from '../instance';
import { quizPlayabilityIssues, readQuizFile } from './format';
import {
	formatQuizPersistReport,
	formatQuizPersistSummary,
	persistQuiz,
	quizPersistCounts,
	QuizNotPlayableError
} from './persist';

const USAGE = `Usage: pnpm quiz:persist --dev|--prod --file <yaml>

${INSTANCE_USAGE}

Options:
  --file <yaml>     Quiz file to install; required, with no default
  --help            Show this message

Installs exactly the Quiz named by the file's quiz_code in one transaction:
upserts the Quiz by code, replaces its display name, upserts Questions by
number, replaces Slots and Options, deletes Questions absent from the file, and
deletes every Blind Run, Feedback Run and reply of that Quiz for every learner.
Other Quizzes, Accounts, Group memberships and Tour content are kept. Every
Slot and choice must have exactly three Distractors; run
pnpm quiz:parse:distractors --file <yaml> first to generate missing ones.
Option order is assigned deterministically at persist. The command is
deterministic: it calls no model and needs no network. Dev never prompts. On
prod it shows the exact content and progress counts it will destroy and
requires typing "prod"; any other answer or EOF aborts nonzero with nothing
written. The YAML shape is specified in docs/quiz-format.md.`;

type QuizCliOptions = { instance: Instance; filePath: string };

function parseQuizCliArgs(argv: string[]): QuizCliOptions | null {
	exitOnHelp(argv, USAGE);

	try {
		const instance = instanceFromArgv(argv);
		if (!instance) throw new Error(INSTANCE_REQUIRED_MESSAGE);

		let filePath: string | null = null;
		for (let index = 0; index < argv.length; index += 1) {
			const argument = argv[index];
			if (INSTANCE_FLAGS.includes(argument)) continue;
			if (argument === '--file') {
				filePath = nextValue(argv, ++index, '--file');
				continue;
			}
			throw new Error(`Unknown argument: ${argument}`);
		}

		if (filePath === null) {
			throw new Error('A Quiz file path is required: pass --file <yaml>.');
		}
		return { instance, filePath };
	} catch (error) {
		reportUsageError(error, USAGE);
		return null;
	}
}

async function main(argv: string[]): Promise<void> {
	const options = parseQuizCliArgs(argv);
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

	const loaded = readQuizFile(options.filePath);
	if (loaded.status !== 'loaded') {
		if (loaded.status === 'missing') {
			console.error(`Quiz file not found at ${options.filePath}.`);
		} else {
			console.error(`Invalid quiz file ${options.filePath}:`);
			console.error(loaded.error.message);
		}
		process.exitCode = 1;
		return;
	}

	const issues = quizPlayabilityIssues(loaded.quiz);
	if (issues.length > 0) {
		console.error(`Quiz file ${options.filePath} is not playable:`);
		for (const issue of issues) {
			console.error(`  ${issue.path}: ${issue.message}`);
		}
		console.error(
			`Run pnpm quiz:parse:distractors --file ${options.filePath} to generate the missing Distractors.`
		);
		process.exitCode = 1;
		return;
	}

	if (options.instance === 'prod') {
		const counts = withExistingDatabase(file, (db) => quizPersistCounts(db, loaded.quiz));
		const confirmed = await confirmTypedProd(formatQuizPersistSummary(loaded.quiz, counts));
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	}

	const { db, close } = openDatabase(file);
	try {
		console.log(formatQuizPersistReport(persistQuiz({ db, quiz: loaded.quiz })));
	} catch (error) {
		if (error instanceof QuizNotPlayableError) {
			console.error(`Quiz file ${options.filePath} is not playable:`);
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	} finally {
		close();
	}
}

void main(process.argv.slice(2));
