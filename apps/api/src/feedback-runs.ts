import { and, eq } from 'drizzle-orm';
import {
	finishReady,
	isQuizRunStatus,
	quizResultCounts,
	replyChoicesComplete,
	type QuizFeedbackReveal,
	type QuizFeedbackReveals,
	type QuizFeedbackRunView,
	type QuizReplyChoice,
	type QuizResultCounts,
	type QuizRunReplies,
	type QuizRunStatus
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import {
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizQuestions,
	quizSlots
} from './db/schema';
import {
	choiceSlot,
	findQuiz,
	loadReplies as loadBlindReplies,
	loadStoredQuestions,
	questionCorrect,
	toQuestionView,
	validateChoices,
	type QuizRow,
	type RunRow,
	type StoredQuestion
} from './quiz-runs';

type FeedbackRunRow = RunRow & { blindRunId: number | null };

export type FeedbackRunError =
	| 'quiz-not-found'
	| 'run-not-found'
	| 'question-not-found'
	| 'invalid-reply'
	| 'run-completed'
	| 'run-incomplete'
	| 'reply-locked'
	| 'feedback-unavailable';

export type FeedbackRunFailure = {
	status: 'error';
	error: FeedbackRunError;
	code: 400 | 404 | 409;
};

export type FeedbackRunOutcome =
	| { status: 'ok'; run: QuizFeedbackRunView }
	| FeedbackRunFailure;

export type FeedbackFinishOutcome =
	| { status: 'ok'; counts: QuizResultCounts }
	| FeedbackRunFailure;

function failure(error: FeedbackRunError, code: 400 | 404 | 409): FeedbackRunFailure {
	return { status: 'error', error, code };
}

/** At most one Feedback Run exists per learner and Quiz. */
function findFeedbackRun(
	db: SusaninDatabase,
	quizId: number,
	accountId: number
): FeedbackRunRow | undefined {
	const row = db
		.select({
			id: feedbackRuns.id,
			status: feedbackRuns.status,
			blindRunId: feedbackRuns.blindRunId
		})
		.from(feedbackRuns)
		.where(and(eq(feedbackRuns.quizId, quizId), eq(feedbackRuns.accountId, accountId)))
		.get();

	if (!row || !isQuizRunStatus(row.status)) return undefined;
	return { id: row.id, status: row.status, blindRunId: row.blindRunId };
}

/** The latest completed Blind Result, or undefined when there is none. */
function findCompletedBlindRun(
	db: SusaninDatabase,
	quizId: number,
	accountId: number
): RunRow | undefined {
	const row = db
		.select({ id: blindRuns.id, status: blindRuns.status })
		.from(blindRuns)
		.where(
			and(
				eq(blindRuns.quizId, quizId),
				eq(blindRuns.accountId, accountId),
				eq(blindRuns.status, 'completed')
			)
		)
		.get();

	if (!row || !isQuizRunStatus(row.status)) return undefined;
	return { id: row.id, status: row.status };
}

function loadSnapshotQuestionIds(db: SusaninDatabase, runId: number): number[] {
	return db
		.select({ questionId: feedbackRunQuestions.questionId })
		.from(feedbackRunQuestions)
		.where(eq(feedbackRunQuestions.runId, runId))
		.all()
		.map((row) => row.questionId);
}

/**
 * The Questions failed in a completed Blind Result: any Question with a wrong
 * Slot. A missing reply is treated as failed so a corrupt baseline never
 * silently drops practice material.
 */
function failedQuestionIds(
	db: SusaninDatabase,
	quizId: number,
	blindRunId: number
): number[] {
	const replies = loadBlindReplies(db, blindRunId);

	return loadStoredQuestions(db, quizId)
		.filter((question) => {
			const choices = replies[String(question.number)] ?? [];
			return !(
				replyChoicesComplete(question, choices) && questionCorrect(question, choices)
			);
		})
		.map((question) => question.id);
}

/** The current Feedback Run, or a refusal when none exists. */
export function loadFeedbackRun(
	db: SusaninDatabase,
	input: { accountId: number; code: string }
): FeedbackRunOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const run = findFeedbackRun(db, quiz.id, input.accountId);
	if (!run) return failure('run-not-found', 404);

	return { status: 'ok', run: loadPayload(db, quiz, run) };
}

/**
 * Starts a fresh Feedback pass over the latest Blind Result's failed Questions,
 * or resumes the unfinished one. A fresh pass requires failed Questions; a
 * resume is always allowed, even while a Blind retry has replaced the baseline.
 */
export function startFeedbackRun(
	db: SusaninDatabase,
	input: { accountId: number; code: string; startedAt: number }
): FeedbackRunOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const existing = findFeedbackRun(db, quiz.id, input.accountId);
	if (existing?.status === 'incomplete') {
		return { status: 'ok', run: loadPayload(db, quiz, existing) };
	}

	const baseline = findCompletedBlindRun(db, quiz.id, input.accountId);
	if (!baseline) return failure('feedback-unavailable', 409);

	const failed = failedQuestionIds(db, quiz.id, baseline.id);
	if (failed.length === 0) return failure('feedback-unavailable', 409);

	const inserted = db.transaction((tx) => {
		tx.delete(feedbackRuns)
			.where(
				and(eq(feedbackRuns.quizId, quiz.id), eq(feedbackRuns.accountId, input.accountId))
			)
			.run();

		const run = tx
			.insert(feedbackRuns)
			.values({
				quizId: quiz.id,
				accountId: input.accountId,
				blindRunId: baseline.id,
				status: 'incomplete',
				startedAt: input.startedAt
			})
			.returning({ id: feedbackRuns.id })
			.get();
		if (!run) throw new Error(`Could not start a Feedback Run for ${input.code}.`);

		for (const questionId of failed) {
			tx.insert(feedbackRunQuestions).values({ runId: run.id, questionId }).run();
		}

		return { id: run.id, status: 'incomplete' as const, blindRunId: baseline.id };
	});

	return { status: 'ok', run: loadPayload(db, quiz, inserted) };
}

/**
 * Writes one Feedback Question reply exactly once. Unknown Questions, missing
 * Slots and unknown Options are refused; a submitted Question stays locked.
 */
export function writeFeedbackReply(
	db: SusaninDatabase,
	input: {
		accountId: number;
		code: string;
		questionNumber: number;
		choices: QuizReplyChoice[];
	}
): FeedbackRunOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const run = findFeedbackRun(db, quiz.id, input.accountId);
	if (!run) return failure('run-not-found', 404);
	if (run.status === 'completed') return failure('run-completed', 409);

	const snapshot = new Set(loadSnapshotQuestionIds(db, run.id));
	const question = loadStoredQuestions(db, quiz.id).find(
		(candidate) =>
			candidate.number === input.questionNumber && snapshot.has(candidate.id)
	);
	if (!question) return failure('question-not-found', 404);

	const existing = db
		.select({ id: feedbackReplyChoices.id })
		.from(feedbackReplyChoices)
		.where(
			and(
				eq(feedbackReplyChoices.runId, run.id),
				eq(feedbackReplyChoices.questionId, question.id)
			)
		)
		.get();
	if (existing) return failure('reply-locked', 409);

	const choices = validateChoices(question, input.choices);
	if (!choices) return failure('invalid-reply', 400);

	db.transaction((tx) => {
		for (const choice of choices) {
			tx.insert(feedbackReplyChoices)
				.values({
					runId: run.id,
					questionId: question.id,
					slotId: choice.slotId,
					optionId: choice.optionId
				})
				.run();
		}
	});

	return { status: 'ok', run: loadPayload(db, quiz, run) };
}

/** Finishes a fully answered Feedback pass and returns that pass's counts only. */
export function finishFeedbackRun(
	db: SusaninDatabase,
	input: { accountId: number; code: string; completedAt: number }
): FeedbackFinishOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const run = findFeedbackRun(db, quiz.id, input.accountId);
	if (!run) return failure('run-not-found', 404);
	if (run.status === 'completed') return failure('run-completed', 409);

	const questions = snapshotQuestions(db, quiz.id, run.id);
	const replies = loadFeedbackReplies(db, run.id);
	const answered = questions.map((question) =>
		replyChoicesComplete(question, replies[String(question.number)] ?? [])
	);
	if (!finishReady(answered)) return failure('run-incomplete', 409);

	const counts = quizResultCounts(
		questions.map((question) =>
			questionCorrect(question, replies[String(question.number)] ?? [])
		)
	);

	db.update(feedbackRuns)
		.set({ status: 'completed', completedAt: input.completedAt })
		.where(eq(feedbackRuns.id, run.id))
		.run();

	return { status: 'ok', counts };
}

function snapshotQuestions(
	db: SusaninDatabase,
	quizId: number,
	runId: number
): StoredQuestion[] {
	const snapshot = new Set(loadSnapshotQuestionIds(db, runId));
	return loadStoredQuestions(db, quizId).filter((question) => snapshot.has(question.id));
}

function loadPayload(
	db: SusaninDatabase,
	quiz: QuizRow,
	run: FeedbackRunRow
): QuizFeedbackRunView {
	const questions = snapshotQuestions(db, quiz.id, run.id);
	const replies = loadFeedbackReplies(db, run.id);
	const reveals: QuizFeedbackReveals = {};
	let answered = 0;

	for (const question of questions) {
		const choices = replies[String(question.number)] ?? [];
		if (!replyChoicesComplete(question, choices)) continue;
		answered += 1;
		reveals[String(question.number)] = revealQuestion(question, choices);
	}

	return {
		code: quiz.code,
		name: quiz.name,
		status: run.status,
		answered,
		total: questions.length,
		questions: questions.map(toQuestionView),
		replies,
		reveals
	};
}

/** Right/wrong per Slot, with the correct Option revealed only for a wrong choice. */
function revealQuestion(
	question: StoredQuestion,
	choices: readonly QuizReplyChoice[]
): QuizFeedbackReveal {
	const revealed = choices.map((choice) => {
		const slot = choiceSlot(question, choice.slot);
		if (slot === undefined) {
			return { slot: choice.slot, correct: false, correctOptionId: null };
		}

		const options = slot === null ? question.wholeOptions : slot.options;
		const chosen = options.find((option) => option.id === choice.optionId);
		const correct = chosen?.isCorrect === true;
		const correctOption = options.find((option) => option.isCorrect);

		return {
			slot: choice.slot,
			correct,
			correctOptionId: correct ? null : (correctOption?.id ?? null)
		};
	});

	return {
		correct: revealed.length > 0 && revealed.every((choice) => choice.correct),
		choices: revealed
	};
}

/** Stored Feedback replies keyed by Question number, with whole answers carrying a null Slot. */
function loadFeedbackReplies(db: SusaninDatabase, runId: number): QuizRunReplies {
	const rows = db
		.select({
			questionNumber: quizQuestions.number,
			slotPosition: quizSlots.position,
			optionId: feedbackReplyChoices.optionId
		})
		.from(feedbackReplyChoices)
		.innerJoin(quizQuestions, eq(quizQuestions.id, feedbackReplyChoices.questionId))
		.leftJoin(quizSlots, eq(quizSlots.id, feedbackReplyChoices.slotId))
		.where(eq(feedbackReplyChoices.runId, runId))
		.orderBy(quizQuestions.number, quizSlots.position)
		.all();

	const replies: QuizRunReplies = {};
	for (const row of rows) {
		const key = String(row.questionNumber);
		const list = replies[key];
		const choice: QuizReplyChoice = { slot: row.slotPosition ?? null, optionId: row.optionId };
		if (list) list.push(choice);
		else replies[key] = [choice];
	}
	return replies;
}
