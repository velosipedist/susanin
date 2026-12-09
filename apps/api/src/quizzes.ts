import { eq, inArray, sql } from 'drizzle-orm';
import {
	blindRunSummaryStatus,
	feedbackAvailable,
	isQuizRunStatus,
	quizRating,
	type QuizFeedbackSummary,
	type QuizListResponse,
	type QuizRunStatus,
	type QuizRunSummary,
	type QuizSummary
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import {
	blindDontKnows,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes
} from './db/schema';

type QuizRow = { id: number; code: string; name: string };
type QuestionRow = { id: number; quizId: number; slotCount: number };
type RunRow = { id: number; quizId: number; status: QuizRunStatus };
type ReplyRow = { runId: number; questionId: number; correct: boolean };
type ReplyGroup = { count: number; allCorrect: boolean };
type RepliesByQuestion = Map<number, ReplyGroup>;
type RepliesByRun = Map<number, RepliesByQuestion>;
type MarkedByRun = Map<number, Set<number>>;

type RunStats = {
	/** Questions with every Slot replied. */
	answered: number;
	/** Answered Questions whose every reply was right. */
	correct: number;
	/** Answered Questions with at least one wrong reply. */
	failed: number;
};

/**
 * The Quiz list for one learner. Quizzes are global: the learner's Group never
 * filters them. Every count is derived on read, so no Rating or progress is
 * stored anywhere.
 */
export function loadQuizList(db: SusaninDatabase, accountId: number): QuizListResponse {
	const quizRows = db
		.select({ id: quizzes.id, code: quizzes.code, name: quizzes.name })
		.from(quizzes)
		.orderBy(quizzes.code)
		.all();

	if (quizRows.length === 0) return { quizzes: [] };

	const questionRows = loadQuestionRows(db);
	const questionsByQuiz = groupQuestionsByQuiz(questionRows);
	const expectedReplies = expectedRepliesByQuestion(questionRows);

	const blindRunsByQuiz = loadBlindRuns(db, accountId);
	const blindRunIds = [...blindRunsByQuiz.values()].flatMap(runIdsOf);
	const blindReplies = loadBlindReplies(db, blindRunIds);
	const blindMarkers = loadBlindMarkers(db, blindRunIds);
	const feedback = loadFeedbackRuns(db, accountId);

	return {
		quizzes: quizRows.map((quiz) =>
			summariseQuiz(quiz, {
				questions: questionsByQuiz.get(quiz.id) ?? [],
				expectedReplies,
				blindRuns: blindRunsByQuiz.get(quiz.id),
				blindReplies,
				blindMarkers,
				feedbackRun: feedback.runs.get(quiz.id),
				feedbackQuestions: feedback.questions,
				feedbackReplies: feedback.replies
			})
		)
	};
}

/** The stored Questions of every Quiz with how many Slots each one expects. */
function loadQuestionRows(db: SusaninDatabase): QuestionRow[] {
	return db
		.select({
			id: quizQuestions.id,
			quizId: quizQuestions.quizId,
			slotCount: sql<number>`count(${quizSlots.id})`
		})
		.from(quizQuestions)
		.leftJoin(quizSlots, eq(quizSlots.questionId, quizQuestions.id))
		.groupBy(quizQuestions.id)
		.all();
}

function groupQuestionsByQuiz(rows: QuestionRow[]): Map<number, QuestionRow[]> {
	const byQuiz = new Map<number, QuestionRow[]>();
	for (const row of rows) {
		const list = byQuiz.get(row.quizId);
		if (list) list.push(row);
		else byQuiz.set(row.quizId, [row]);
	}
	return byQuiz;
}

/** A Slot-less Question needs one whole-answer reply; a slotted one needs every Slot. */
function expectedRepliesByQuestion(rows: QuestionRow[]): Map<number, number> {
	return new Map(rows.map((row) => [row.id, row.slotCount > 0 ? row.slotCount : 1]));
}

/** At most one open and one completed Blind Run per Quiz, keyed by Quiz. */
function loadBlindRuns(db: SusaninDatabase, accountId: number): Map<number, RunRow[]> {
	const rows = db
		.select({ id: blindRuns.id, quizId: blindRuns.quizId, status: blindRuns.status })
		.from(blindRuns)
		.where(eq(blindRuns.accountId, accountId))
		.all();

	const byQuiz = new Map<number, RunRow[]>();
	for (const row of rows) {
		const status = isQuizRunStatus(row.status) ? row.status : null;
		if (!status) continue;
		const run: RunRow = { id: row.id, quizId: row.quizId, status };
		const list = byQuiz.get(run.quizId);
		if (list) list.push(run);
		else byQuiz.set(run.quizId, [run]);
	}
	return byQuiz;
}

function runIdsOf(runs: RunRow[]): number[] {
	return runs.map((run) => run.id);
}

function loadBlindReplies(db: SusaninDatabase, runIds: number[]): RepliesByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({
			runId: blindReplyChoices.runId,
			questionId: blindReplyChoices.questionId,
			correct: quizOptions.isCorrect
		})
		.from(blindReplyChoices)
		.innerJoin(quizOptions, eq(quizOptions.id, blindReplyChoices.optionId))
		.where(inArray(blindReplyChoices.runId, runIds))
		.all();

	return groupReplies(rows);
}

/** Don't know markers per run, keyed by run then Question id. */
function loadBlindMarkers(db: SusaninDatabase, runIds: number[]): MarkedByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({ runId: blindDontKnows.runId, questionId: blindDontKnows.questionId })
		.from(blindDontKnows)
		.where(inArray(blindDontKnows.runId, runIds))
		.all();

	const byRun: MarkedByRun = new Map();
	for (const row of rows) {
		const marked = byRun.get(row.runId);
		if (marked) marked.add(row.questionId);
		else byRun.set(row.runId, new Set([row.questionId]));
	}
	return byRun;
}

type FeedbackLookup = {
	runs: Map<number, RunRow>;
	questions: Map<number, number[]>;
	replies: RepliesByRun;
};

/** One Feedback Run per Quiz at most; its snapshot and replies are read apart from Blind. */
function loadFeedbackRuns(db: SusaninDatabase, accountId: number): FeedbackLookup {
	const rows = db
		.select({ id: feedbackRuns.id, quizId: feedbackRuns.quizId, status: feedbackRuns.status })
		.from(feedbackRuns)
		.where(eq(feedbackRuns.accountId, accountId))
		.all();

	const runs = new Map<number, RunRow>();
	for (const row of rows) {
		const status = isQuizRunStatus(row.status) ? row.status : null;
		if (!status) continue;
		runs.set(row.quizId, { id: row.id, quizId: row.quizId, status });
	}

	const runIds = runIdsOf([...runs.values()]);
	if (runIds.length === 0) {
		return { runs, questions: new Map(), replies: new Map() };
	}

	const questionRows = db
		.select({ runId: feedbackRunQuestions.runId, questionId: feedbackRunQuestions.questionId })
		.from(feedbackRunQuestions)
		.where(inArray(feedbackRunQuestions.runId, runIds))
		.all();

	const questions = new Map<number, number[]>();
	for (const row of questionRows) {
		const list = questions.get(row.runId);
		if (list) list.push(row.questionId);
		else questions.set(row.runId, [row.questionId]);
	}

	const replyRows = db
		.select({
			runId: feedbackReplyChoices.runId,
			questionId: feedbackReplyChoices.questionId,
			correct: quizOptions.isCorrect
		})
		.from(feedbackReplyChoices)
		.innerJoin(quizOptions, eq(quizOptions.id, feedbackReplyChoices.optionId))
		.where(inArray(feedbackReplyChoices.runId, runIds))
		.all();

	return { runs, questions, replies: groupReplies(replyRows) };
}

function groupReplies(rows: ReplyRow[]): RepliesByRun {
	const byRun: RepliesByRun = new Map();

	for (const row of rows) {
		let byQuestion = byRun.get(row.runId);
		if (!byQuestion) {
			byQuestion = new Map();
			byRun.set(row.runId, byQuestion);
		}

		const group = byQuestion.get(row.questionId);
		if (group) {
			group.count += 1;
			group.allCorrect = group.allCorrect && row.correct;
		} else {
			byQuestion.set(row.questionId, { count: 1, allCorrect: row.correct });
		}
	}

	return byRun;
}

/**
 * Counts fully replied Questions and Don't know markers as answered. A partial
 * Slot reply is not answered yet; a marker is always failed.
 */
function runStats(
	replies: RepliesByQuestion | undefined,
	questionIds: readonly number[],
	expectedReplies: Map<number, number>,
	marked: ReadonlySet<number> | undefined
): RunStats {
	let answered = 0;
	let correct = 0;
	let failed = 0;

	for (const questionId of questionIds) {
		const group = replies?.get(questionId);
		const expected = expectedReplies.get(questionId) ?? 1;
		const isMarked = marked?.has(questionId) ?? false;
		if (!isMarked && (!group || group.count < expected)) continue;

		answered += 1;
		if (!isMarked && group?.allCorrect) correct += 1;
		else failed += 1;
	}

	return { answered, correct, failed };
}

function summariseQuiz(
	quiz: QuizRow,
	input: {
		questions: QuestionRow[];
		expectedReplies: Map<number, number>;
		blindRuns: RunRow[] | undefined;
		blindReplies: RepliesByRun;
		blindMarkers: MarkedByRun;
		feedbackRun: RunRow | undefined;
		feedbackQuestions: Map<number, number[]>;
		feedbackReplies: RepliesByRun;
	}
): QuizSummary {
	const questionIds = input.questions.map((question) => question.id);
	const total = questionIds.length;
	const completed = input.blindRuns?.find((run) => run.status === 'completed');
	const incomplete = input.blindRuns?.find((run) => run.status === 'incomplete');

	const completedStats = completed
		? runStats(
				input.blindReplies.get(completed.id),
				questionIds,
				input.expectedReplies,
				input.blindMarkers.get(completed.id)
			)
		: null;
	const current = currentBlindRun(
		completed,
		incomplete,
		input.blindReplies,
		input.blindMarkers
	);

	return {
		code: quiz.code,
		name: quiz.name,
		rating: quizRating(completedStats ? { correct: completedStats.correct, total } : null),
		blind: blindSummary(
			current,
			questionIds,
			input.blindReplies,
			input.expectedReplies,
			input.blindMarkers
		),
		feedback: feedbackSummary({
			status: input.feedbackRun?.status ?? null,
			failedInLatestBlindResult: completedStats?.failed ?? null,
			questionIds: input.feedbackRun
				? (input.feedbackQuestions.get(input.feedbackRun.id) ?? [])
				: [],
			replies: input.feedbackRun ? input.feedbackReplies.get(input.feedbackRun.id) : undefined,
			expectedReplies: input.expectedReplies
		})
	};
}

/**
 * An open Run with any reply or Don't know marker is the current one; an empty
 * open Run leaves the completed result in view until its first reply.
 */
function currentBlindRun(
	completed: RunRow | undefined,
	incomplete: RunRow | undefined,
	replies: RepliesByRun,
	markers: MarkedByRun
): RunRow | undefined {
	if (!incomplete) return completed;
	const hasReply = (replies.get(incomplete.id)?.size ?? 0) > 0;
	const hasMarker = (markers.get(incomplete.id)?.size ?? 0) > 0;
	if (hasReply || hasMarker) return incomplete;
	return completed ?? incomplete;
}

function blindSummary(
	run: RunRow | undefined,
	questionIds: readonly number[],
	replies: RepliesByRun,
	expectedReplies: Map<number, number>,
	markers: MarkedByRun
): QuizRunSummary {
	const runReplies = run ? replies.get(run.id) : undefined;
	const runMarkers = run ? markers.get(run.id) : undefined;

	return {
		status: blindRunSummaryStatus(
			run?.status ?? null,
			(runReplies?.size ?? 0) > 0 || (runMarkers?.size ?? 0) > 0
		),
		answered: runStats(runReplies, questionIds, expectedReplies, runMarkers).answered,
		total: questionIds.length
	};
}

function feedbackSummary(input: {
	status: QuizRunStatus | null;
	failedInLatestBlindResult: number | null;
	questionIds: number[];
	replies: RepliesByQuestion | undefined;
	expectedReplies: Map<number, number>;
}): QuizFeedbackSummary {
	const stats = runStats(input.replies, input.questionIds, input.expectedReplies, undefined);

	return {
		available: feedbackAvailable(input.failedInLatestBlindResult, input.status),
		status: input.status ?? 'none',
		answered: stats.answered,
		total: input.questionIds.length
	};
}
