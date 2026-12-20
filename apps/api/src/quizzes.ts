import { eq, sql } from 'drizzle-orm';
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
import { blindRuns, feedbackRuns, quizQuestions, quizSlots, quizzes } from './db/schema';
import { loadDontKnowsByRun, type DontKnowsByRun } from './quiz-runs';
import {
	loadBlindReplyGroups,
	loadFeedbackReplyGroups,
	loadFeedbackSnapshots,
	runStats,
	type RepliesByQuestion,
	type RepliesByRun
} from './quiz-stats';

type QuizRow = { id: number; code: string; name: string };
type QuestionRow = { id: number; quizId: number; slotCount: number };
type RunRow = { id: number; quizId: number; status: QuizRunStatus };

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
	const blindReplies = loadBlindReplyGroups(db, blindRunIds);
	const blindMarkers = loadDontKnowsByRun(db, blindRunIds);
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
	return {
		runs,
		questions: loadFeedbackSnapshots(db, runIds),
		replies: loadFeedbackReplyGroups(db, runIds)
	};
}

function summariseQuiz(
	quiz: QuizRow,
	input: {
		questions: QuestionRow[];
		expectedReplies: Map<number, number>;
		blindRuns: RunRow[] | undefined;
		blindReplies: RepliesByRun;
		blindMarkers: DontKnowsByRun;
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
	markers: DontKnowsByRun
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
	markers: DontKnowsByRun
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
	const stats = runStats(input.replies, input.questionIds, input.expectedReplies);

	return {
		available: feedbackAvailable(input.failedInLatestBlindResult, input.status),
		status: input.status ?? 'none',
		answered: stats.answered,
		total: input.questionIds.length
	};
}
