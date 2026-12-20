import { confirmAdminTouchedQuiz, confirmTypedProd } from '../confirm';
import { parseInstanceFileCliArgs } from '../content-cli';
import { databaseReadiness, openDatabase, withExistingDatabase } from '../db';
import { databaseFileFor, INSTANCE_USAGE } from '../instance';
import { quizPlayabilityIssues, readQuizFile, type QuizPlayabilityIssue } from './format';
import {
	formatQuizPersistReport,
	formatQuizPersistSummary,
	isQuizAdminTouched,
	persistQuiz,
	quizPersistPlan,
	QuizNotPlayableError
} from './persist';

const USAGE = `Usage: pnpm quiz:persist --dev|--prod --file <yaml>

${INSTANCE_USAGE}

Options:
  --file <yaml>     Quiz file to install; required, with no default
  --help            Show this message

Installs exactly the Quiz named by the file's quiz_code in one transaction:
upserts the Quiz by code, replaces its display name, and matches Questions by
number. A Question whose correct answers and Slot shape are unchanged keeps its
Option ids and every Blind and Feedback reply; its text and Distractor texts are
updated in place. A changed correct answer, Slot count or position, slotted or
Slot-less shape, or malformed stored Option set resets only that Question and
its replies. Added Questions have no replies; removed Questions are deleted with
their replies. Blind Runs and Feedback Runs survive; Feedback Runs lose reset or
removed Questions and are deleted when their snapshot becomes empty. A completed
Blind Run that no longer covers every current Question gets a continuation open
run carrying its surviving replies when the Account has no open run; the
completed result stays until the continuation's first reply. Other Quizzes,
Accounts, Group memberships and Tour content are kept. Every Slot and
choice must have exactly three Distractors; run
pnpm quiz:parse:distractors --file <yaml> first to generate missing ones.
Fresh installs and reset Questions get a deterministic stored Option order;
unchanged Questions keep their stored Option order and ids. The command is
deterministic: it calls no model and needs no network. Dev never prompts for an
unflagged Quiz. On prod it shows exact counts of Questions kept (and edited),
reset, added and removed, the reply and Feedback Run impact, and the
continuation open runs created, and requires typing "prod"; any other answer or
EOF aborts nonzero with nothing written. When the Quiz is Admin-touched (its
admin_touched flag is set), persist writes nothing until the operator types the
exact quiz_code in an interactive terminal, on dev and prod; prod also still
requires typing "prod". Both confirmations must pass, and a confirmed persist
clears the flag in the same transaction. The YAML shape and the Admin-touched
guard are specified in docs/quiz-format.md (ADR 0013).`;

async function main(argv: string[]): Promise<void> {
	const options = parseInstanceFileCliArgs(argv, USAGE, 'Quiz');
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
		reportQuizNotPlayable(options.filePath, issues);
		return;
	}

	const { adminTouched, plan } = withExistingDatabase(file, (db) => ({
		adminTouched: isQuizAdminTouched(db, loaded.quiz.code),
		plan: options.instance === 'prod' ? quizPersistPlan(db, loaded.quiz) : undefined
	}));

	if (adminTouched) {
		const confirmed = await confirmAdminTouchedQuiz({
			name: loaded.quiz.name,
			code: loaded.quiz.code,
			prodSummary: plan ? formatQuizPersistSummary(loaded.quiz, plan) : undefined
		});
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	} else if (plan) {
		const confirmed = await confirmTypedProd(formatQuizPersistSummary(loaded.quiz, plan));
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	}

	const { db, close } = openDatabase(file);
	try {
		console.log(formatQuizPersistReport(persistQuiz({ db, quiz: loaded.quiz, plan })));
	} catch (error) {
		if (error instanceof QuizNotPlayableError) {
			reportQuizNotPlayable(options.filePath, error.issues);
			return;
		}
		throw error;
	} finally {
		close();
	}
}

/** Reports the unplayable option sets and the command that generates them. */
function reportQuizNotPlayable(filePath: string, issues: QuizPlayabilityIssue[]): void {
	console.error(`Quiz file ${filePath} is not playable:`);
	for (const issue of issues) {
		console.error(`  ${issue.path}: ${issue.message}`);
	}
	console.error(
		`Run pnpm quiz:parse:distractors --file ${filePath} to generate the missing Distractors.`
	);
	process.exitCode = 1;
}

void main(process.argv.slice(2));
