import { and, eq, inArray } from 'drizzle-orm';
import {
	finishReady,
	isQuizRunStatus,
	questionAnswered,
	quizResultCounts,
	replyChoicesComplete,
	type QuizBlindRunView,
	type QuizQuestionView,
	type QuizReplyChoice,
	type QuizResultCounts,
	type QuizRunReplies,
	type QuizRunStatus
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import {
	blindDontKnows,
	blindReplyChoices,
	blindRuns,
	feedbackRuns,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes
} from './db/schema';

export type QuizRow = { id: number; code: string; name: string };
export type RunRow = { id: number; status: QuizRunStatus };

export type StoredOption = { id: number; text: string; isCorrect: boolean };
type StoredSlot = { id: number; position: number; answer: string; options: StoredOption[] };
export type StoredQuestion = {
	id: number;
	number: number;
	text: string;
	slots: StoredSlot[];
	wholeOptions: StoredOption[];
};
type ResolvedChoice = { slotId: number | null; optionId: number };

type BlindRuns = { incomplete?: RunRow; completed?: RunRow };

export type BlindRunError =
	| 'quiz-not-found'
	| 'run-not-found'
	| 'question-not-found'
	| 'invalid-reply'
	| 'run-completed'
	| 'run-incomplete';

export type BlindRunFailure = {
	status: 'error';
	error: BlindRunError;
	code: 400 | 404 | 409;
};

export type BlindRunOutcome = { status: 'ok'; run: QuizBlindRunView } | BlindRunFailure;

export type BlindFinishOutcome =
	| { status: 'ok'; counts: QuizResultCounts }
	| BlindRunFailure;

function failure(error: BlindRunError, code: 400 | 404 | 409): BlindRunFailure {
	return { status: 'error', error, code };
}

/** The refusal when the learner has no unfinished Blind Run to write to. */
function missingIncompleteRun(runs: BlindRuns): BlindRunFailure {
	return runs.completed ? failure('run-completed', 409) : failure('run-not-found', 404);
}

export function findQuiz(db: SusaninDatabase, code: string): QuizRow | undefined {
	return db
		.select({ id: quizzes.id, code: quizzes.code, name: quizzes.name })
		.from(quizzes)
		.where(eq(quizzes.code, code))
		.get();
}

/** At most one incomplete and one completed Blind Run exist per learner and Quiz. */
function findRuns(db: SusaninDatabase, quizId: number, accountId: number): BlindRuns {
	const rows = db
		.select({ id: blindRuns.id, status: blindRuns.status })
		.from(blindRuns)
		.where(and(eq(blindRuns.quizId, quizId), eq(blindRuns.accountId, accountId)))
		.all();

	const runs: BlindRuns = {};
	for (const row of rows) {
		if (!isQuizRunStatus(row.status)) continue;
		const run: RunRow = { id: row.id, status: row.status };
		if (run.status === 'incomplete') runs.incomplete = run;
		else runs.completed = run;
	}
	return runs;
}

/** Reads the current run: the unfinished attempt, or the latest Blind Result. */
export function loadBlindRun(
	db: SusaninDatabase,
	input: { accountId: number; code: string }
): BlindRunOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const runs = findRuns(db, quiz.id, input.accountId);
	const run = runs.incomplete ?? runs.completed;
	if (!run) return failure('run-not-found', 404);

	return { status: 'ok', run: loadPayload(db, quiz, run) };
}

/** Starts a Blind Run or returns the unfinished one; a completed result is untouched. */
export function startBlindRun(
	db: SusaninDatabase,
	input: { accountId: number; code: string; startedAt: number }
): BlindRunOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const runs = findRuns(db, quiz.id, input.accountId);
	if (runs.incomplete) {
		return { status: 'ok', run: loadPayload(db, quiz, runs.incomplete) };
	}

	const inserted = db
		.insert(blindRuns)
		.values({
			quizId: quiz.id,
			accountId: input.accountId,
			status: 'incomplete',
			startedAt: input.startedAt
		})
		.returning({ id: blindRuns.id })
		.get();
	if (!inserted) throw new Error(`Could not start a Blind Run for ${input.code}.`);

	return {
		status: 'ok',
		run: loadPayload(db, quiz, { id: inserted.id, status: 'incomplete' })
	};
}

/** Discards an unfinished run's replies and starts a fresh attempt. */
export function restartBlindRun(
	db: SusaninDatabase,
	input: { accountId: number; code: string; startedAt: number }
): BlindRunOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const runs = findRuns(db, quiz.id, input.accountId);
	const current = runs.incomplete;
	if (!current) return failure('run-not-found', 404);

	const inserted = db.transaction((tx) => {
		tx.delete(blindRuns).where(eq(blindRuns.id, current.id)).run();
		return tx
			.insert(blindRuns)
			.values({
				quizId: quiz.id,
				accountId: input.accountId,
				status: 'incomplete',
				startedAt: input.startedAt
			})
			.returning({ id: blindRuns.id })
			.get();
	});
	if (!inserted) throw new Error(`Could not restart a Blind Run for ${input.code}.`);

	const run: RunRow = { id: inserted.id, status: 'incomplete' };
	return { status: 'ok', run: loadPayload(db, quiz, run) };
}

/**
 * Writes one complete Question reply or a Don't know marker. Blind replies
 * upsert while the run is incomplete; a retry's first reply deletes the
 * previous Blind Result and its replies in the same transaction. Either kind of
 * reply replaces the other for the Question.
 */
export function writeBlindReply(
	db: SusaninDatabase,
	input: {
		accountId: number;
		code: string;
		questionNumber: number;
		choices: QuizReplyChoice[];
		dontKnow?: boolean;
	}
): BlindRunOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const runs = findRuns(db, quiz.id, input.accountId);
	const run = runs.incomplete;
	if (!run) return missingIncompleteRun(runs);

	const questions = loadStoredQuestions(db, quiz.id);
	const question = questions.find((candidate) => candidate.number === input.questionNumber);
	if (!question) return failure('question-not-found', 404);

	const dontKnow = input.dontKnow === true;
	const choices = dontKnow ? [] : validateChoices(question, input.choices);
	if (!choices) return failure('invalid-reply', 400);

	db.transaction((tx) => {
		if (runs.completed) {
			tx.delete(blindRuns).where(eq(blindRuns.id, runs.completed.id)).run();
		}
		tx.delete(blindReplyChoices)
			.where(
				and(
					eq(blindReplyChoices.runId, run.id),
					eq(blindReplyChoices.questionId, question.id)
				)
			)
			.run();
		tx.delete(blindDontKnows)
			.where(
				and(eq(blindDontKnows.runId, run.id), eq(blindDontKnows.questionId, question.id))
			)
			.run();

		if (dontKnow) {
			tx.insert(blindDontKnows).values({ runId: run.id, questionId: question.id }).run();
			return;
		}

		for (const choice of choices) {
			tx.insert(blindReplyChoices)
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

/** Finishes a fully answered run and clears this Quiz's Feedback practice. */
export function finishBlindRun(
	db: SusaninDatabase,
	input: { accountId: number; code: string; completedAt: number }
): BlindFinishOutcome {
	const quiz = findQuiz(db, input.code);
	if (!quiz) return failure('quiz-not-found', 404);

	const runs = findRuns(db, quiz.id, input.accountId);
	const run = runs.incomplete;
	if (!run) return missingIncompleteRun(runs);

	const questions = loadStoredQuestions(db, quiz.id);
	const replies = loadBlindReplies(db, run.id);
	const marked = new Set(loadDontKnowQuestionNumbers(db, run.id));
	const answered = questions.map((question) =>
		questionAnswered(question, replies[String(question.number)] ?? [], marked.has(question.number))
	);
	if (!finishReady(answered)) return failure('run-incomplete', 409);

	const counts = quizResultCounts(
		questions.map(
			(question) =>
				!marked.has(question.number) &&
				questionCorrect(question, replies[String(question.number)] ?? [])
		)
	);

	db.transaction((tx) => {
		tx.update(blindRuns)
			.set({ status: 'completed', completedAt: input.completedAt })
			.where(eq(blindRuns.id, run.id))
			.run();
		tx.delete(feedbackRuns)
			.where(
				and(
					eq(feedbackRuns.quizId, quiz.id),
					eq(feedbackRuns.accountId, input.accountId)
				)
			)
			.run();
	});

	return { status: 'ok', counts };
}

/** The Slot a choice targets, null for a whole answer, or undefined when it does not exist. */
export function choiceSlot(
	question: StoredQuestion,
	position: number | null
): StoredSlot | null | undefined {
	if (position === null) return question.slots.length === 0 ? null : undefined;
	return question.slots.find((slot) => slot.position === position);
}

/** Checks a reply against the stored Question and returns the Slot ids to write. */
export function validateChoices(
	question: StoredQuestion,
	choices: readonly QuizReplyChoice[]
): ResolvedChoice[] | null {
	if (!replyChoicesComplete(question, choices)) return null;

	const resolved: ResolvedChoice[] = [];

	for (const choice of choices) {
		const slot = choiceSlot(question, choice.slot);
		if (slot === undefined) return null;

		const options = slot === null ? question.wholeOptions : slot.options;
		if (!options.some((option) => option.id === choice.optionId)) return null;

		resolved.push({ slotId: slot === null ? null : slot.id, optionId: choice.optionId });
	}

	return resolved;
}

/** Whether every reply is a correct Option; an incomplete reply is never correct. */
export function questionCorrect(
	question: StoredQuestion,
	choices: readonly QuizReplyChoice[]
): boolean {
	if (!replyChoicesComplete(question, choices)) return false;

	return choices.every((choice) => {
		const slot = choiceSlot(question, choice.slot);
		if (slot === undefined) return false;

		const options = slot === null ? question.wholeOptions : slot.options;
		return options.some((option) => option.id === choice.optionId && option.isCorrect);
	});
}

function loadPayload(db: SusaninDatabase, quiz: QuizRow, run: RunRow): QuizBlindRunView {
	const questions = loadStoredQuestions(db, quiz.id);
	const replies = loadBlindReplies(db, run.id);
	const dontKnow = loadDontKnowQuestionNumbers(db, run.id);
	return buildPayload(quiz, run, questions, replies, dontKnow);
}

function buildPayload(
	quiz: QuizRow,
	run: RunRow,
	questions: StoredQuestion[],
	replies: QuizRunReplies,
	dontKnow: number[]
): QuizBlindRunView {
	const marked = new Set(dontKnow);
	const answered = questions.filter((question) =>
		questionAnswered(
			question,
			replies[String(question.number)] ?? [],
			marked.has(question.number)
		)
	).length;

	return {
		code: quiz.code,
		name: quiz.name,
		status: run.status,
		answered,
		total: questions.length,
		questions: questions.map(toQuestionView),
		replies,
		dontKnow
	};
}

/** Strips correctness from every Option before a run payload leaves the server. */
export function toQuestionView(question: StoredQuestion): QuizQuestionView {
	return {
		number: question.number,
		text: question.text,
		slots: question.slots.map((slot) => ({
			position: slot.position,
			options: slot.options.map((option) => ({ id: option.id, text: option.text }))
		})),
		options: question.wholeOptions.map((option) => ({ id: option.id, text: option.text }))
	};
}

/** How many replies each stored Question expects: its Slot count, or one whole answer. */
export function expectedRepliesByQuestion(
	questions: readonly StoredQuestion[]
): Map<number, number> {
	return new Map(
		questions.map((question) => [
			question.id,
			question.slots.length === 0 ? 1 : question.slots.length
		])
	);
}

export function loadStoredQuestions(db: SusaninDatabase, quizId: number): StoredQuestion[] {
	const questionRows = db
		.select({ id: quizQuestions.id, number: quizQuestions.number, text: quizQuestions.text })
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quizId))
		.orderBy(quizQuestions.number)
		.all();

	if (questionRows.length === 0) return [];

	const questionIds = questionRows.map((question) => question.id);
	const slotRows = db
		.select({
			id: quizSlots.id,
			questionId: quizSlots.questionId,
			position: quizSlots.position,
			answer: quizSlots.answer
		})
		.from(quizSlots)
		.where(inArray(quizSlots.questionId, questionIds))
		.orderBy(quizSlots.questionId, quizSlots.position)
		.all();
	const optionRows = db
		.select({
			id: quizOptions.id,
			questionId: quizOptions.questionId,
			slotId: quizOptions.slotId,
			text: quizOptions.text,
			isCorrect: quizOptions.isCorrect
		})
		.from(quizOptions)
		.where(inArray(quizOptions.questionId, questionIds))
		.orderBy(quizOptions.questionId, quizOptions.position)
		.all();

	const questions = new Map<number, StoredQuestion>();
	for (const row of questionRows) {
		questions.set(row.id, {
			id: row.id,
			number: row.number,
			text: row.text,
			slots: [],
			wholeOptions: []
		});
	}

	const slots = new Map<number, StoredSlot>();
	for (const row of slotRows) {
		const slot: StoredSlot = {
			id: row.id,
			position: row.position,
			answer: row.answer,
			options: []
		};
		slots.set(row.id, slot);
		questions.get(row.questionId)?.slots.push(slot);
	}

	for (const row of optionRows) {
		const question = questions.get(row.questionId);
		if (!question) continue;
		const option: StoredOption = {
			id: row.id,
			text: row.text,
			isCorrect: row.isCorrect
		};
		if (row.slotId === null) {
			question.wholeOptions.push(option);
		} else {
			slots.get(row.slotId)?.options.push(option);
		}
	}

	return questionRows.map((row) => questions.get(row.id)!);
}

type StoredReplyRow = {
	questionNumber: number;
	slotPosition: number | null;
	optionId: number;
};

/** Groups stored reply rows by Question number, with whole answers carrying a null Slot. */
export function repliesByQuestion(rows: readonly StoredReplyRow[]): QuizRunReplies {
	const replies: QuizRunReplies = {};
	for (const row of rows) {
		const key = String(row.questionNumber);
		const choice: QuizReplyChoice = { slot: row.slotPosition ?? null, optionId: row.optionId };
		const list = replies[key];
		if (list) list.push(choice);
		else replies[key] = [choice];
	}
	return replies;
}

/** Stored Don't know markers as Question numbers, in number order. */
export function loadDontKnowQuestionNumbers(db: SusaninDatabase, runId: number): number[] {
	return db
		.select({ questionNumber: quizQuestions.number })
		.from(blindDontKnows)
		.innerJoin(quizQuestions, eq(quizQuestions.id, blindDontKnows.questionId))
		.where(eq(blindDontKnows.runId, runId))
		.orderBy(quizQuestions.number)
		.all()
		.map((row) => row.questionNumber);
}

export type DontKnowsByRun = Map<number, Set<number>>;

/** Stored Don't know markers grouped by run and Question id. */
export function loadDontKnowsByRun(
	db: SusaninDatabase,
	runIds: readonly number[]
): DontKnowsByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({ runId: blindDontKnows.runId, questionId: blindDontKnows.questionId })
		.from(blindDontKnows)
		.where(inArray(blindDontKnows.runId, [...runIds]))
		.all();

	const byRun = new Map<number, Set<number>>();
	for (const row of rows) {
		const marked = byRun.get(row.runId);
		if (marked) marked.add(row.questionId);
		else byRun.set(row.runId, new Set([row.questionId]));
	}
	return byRun;
}

/** Stored Blind replies keyed by Question number. */
export function loadBlindReplies(db: SusaninDatabase, runId: number): QuizRunReplies {
	const rows = db
		.select({
			questionNumber: quizQuestions.number,
			slotPosition: quizSlots.position,
			optionId: blindReplyChoices.optionId
		})
		.from(blindReplyChoices)
		.innerJoin(quizQuestions, eq(quizQuestions.id, blindReplyChoices.questionId))
		.leftJoin(quizSlots, eq(quizSlots.id, blindReplyChoices.slotId))
		.where(eq(blindReplyChoices.runId, runId))
		.orderBy(quizQuestions.number, quizSlots.position)
		.all();

	return repliesByQuestion(rows);
}
