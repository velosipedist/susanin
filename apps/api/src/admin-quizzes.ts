import { and, eq, inArray } from 'drizzle-orm';
import {
	isGroup,
	isQuizRunStatus,
	quizRating,
	type AdminQuizBlindResult,
	type AdminQuizDetail,
	type AdminQuizFeedbackRun,
	type AdminQuizLearnerRow,
	type AdminQuizListResponse,
	type AdminQuizOpenBlindRun,
	type AdminQuizQuestionSummary,
	type AdminQuizSummary,
	type Group
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import {
	accounts,
	blindDontKnows,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizzes
} from './db/schema';
import { loadStoredQuestions, type StoredQuestion } from './quiz-runs';

/** The columns shared by every Admin Quiz summary response. */
const quizSummaryColumns = {
	code: quizzes.code,
	name: quizzes.name,
	adminTouched: quizzes.adminTouched
};

/** Every installed Quiz for the admin home directory, in Quiz Code order. */
export function loadAdminQuizList(db: SusaninDatabase): AdminQuizListResponse {
	const rows = db
		.select(quizSummaryColumns)
		.from(quizzes)
		.orderBy(quizzes.code)
		.all();

	return { quizzes: rows };
}

/**
 * One Quiz with its Questions in number order and its derived learner roster.
 * The Question list is read-only: each Question carries its text and Slot
 * positions, with an empty list meaning a Slot-less Question.
 */
export function loadAdminQuizDetail(
	db: SusaninDatabase,
	code: string
): AdminQuizDetail | null {
	const quiz = db
		.select({ id: quizzes.id, ...quizSummaryColumns })
		.from(quizzes)
		.where(eq(quizzes.code, code))
		.get();
	if (!quiz) return null;
	const { id: quizId, ...summary } = quiz;

	const storedQuestions = loadStoredQuestions(db, quizId);
	const questions: AdminQuizQuestionSummary[] = storedQuestions.map((question) => ({
		number: question.number,
		text: question.text,
		slots: question.slots.map((slot) => slot.position)
	}));

	return {
		quiz: summary,
		questions,
		roster: loadAdminQuizRoster(db, quizId, storedQuestions)
	};
}

type ReplyGroup = { count: number; allCorrect: boolean };
type RepliesByRun = Map<number, Map<number, ReplyGroup>>;

type ReplyRow = { runId: number; questionId: number; optionId: number };

type RosterAccount = {
	id: number;
	telegramId: number;
	displayName: string;
	group: Group;
};

/**
 * Every grouped account's roster row for one Quiz. All counters are derived
 * from the currently installed Questions and the existing runs and replies:
 * a completed Blind Result covers current Questions (reset or added ones are
 * unanswered), the open Blind Run reports progress, and the Feedback Run covers
 * its snapshot. No attempt history exists to return.
 */
function loadAdminQuizRoster(
	db: SusaninDatabase,
	quizId: number,
	questions: readonly StoredQuestion[]
): AdminQuizLearnerRow[] {
	const accountRows = db
		.select({
			id: accounts.id,
			telegramId: accounts.telegramId,
			displayName: accounts.displayName,
			groupName: accounts.groupName
		})
		.from(accounts)
		.orderBy(accounts.displayName, accounts.telegramId)
		.all();

	const learners: RosterAccount[] = [];
	for (const row of accountRows) {
		if (!isGroup(row.groupName)) continue;
		learners.push({
			id: row.id,
			telegramId: row.telegramId,
			displayName: row.displayName,
			group: row.groupName
		});
	}
	if (learners.length === 0) return [];

	const accountIds = learners.map((learner) => learner.id);
	const questionIds = questions.map((question) => question.id);
	const expectedReplies = new Map(
		questions.map((question) => [
			question.id,
			question.slots.length === 0 ? 1 : question.slots.length
		])
	);
	const optionCorrect = new Map<number, boolean>();
	for (const question of questions) {
		for (const option of question.wholeOptions) optionCorrect.set(option.id, option.isCorrect);
		for (const slot of question.slots) {
			for (const option of slot.options) optionCorrect.set(option.id, option.isCorrect);
		}
	}

	const blindRows = db
		.select({ id: blindRuns.id, accountId: blindRuns.accountId, status: blindRuns.status })
		.from(blindRuns)
		.where(and(eq(blindRuns.quizId, quizId), inArray(blindRuns.accountId, accountIds)))
		.all();
	const blindRunsByAccount = new Map<number, { completed?: number; incomplete?: number }>();
	const blindRunIds: number[] = [];
	for (const row of blindRows) {
		if (!isQuizRunStatus(row.status)) continue;
		blindRunIds.push(row.id);
		const runs = blindRunsByAccount.get(row.accountId) ?? {};
		if (row.status === 'completed') runs.completed = row.id;
		else runs.incomplete = row.id;
		blindRunsByAccount.set(row.accountId, runs);
	}

	const blindReplies = groupRepliesByRun(
		blindRunIds.length === 0
			? []
			: db
					.select({
						runId: blindReplyChoices.runId,
						questionId: blindReplyChoices.questionId,
						optionId: blindReplyChoices.optionId
					})
					.from(blindReplyChoices)
					.where(inArray(blindReplyChoices.runId, blindRunIds))
					.all(),
		optionCorrect
	);
	const blindMarkers = new Map<number, Set<number>>();
	if (blindRunIds.length > 0) {
		const rows = db
			.select({ runId: blindDontKnows.runId, questionId: blindDontKnows.questionId })
			.from(blindDontKnows)
			.where(inArray(blindDontKnows.runId, blindRunIds))
			.all();
		for (const row of rows) {
			const marked = blindMarkers.get(row.runId);
			if (marked) marked.add(row.questionId);
			else blindMarkers.set(row.runId, new Set([row.questionId]));
		}
	}

	const feedbackRows = db
		.select({ id: feedbackRuns.id, accountId: feedbackRuns.accountId, status: feedbackRuns.status })
		.from(feedbackRuns)
		.where(and(eq(feedbackRuns.quizId, quizId), inArray(feedbackRuns.accountId, accountIds)))
		.all();
	const feedbackByAccount = new Map<number, number>();
	const feedbackRunIds: number[] = [];
	for (const row of feedbackRows) {
		if (!isQuizRunStatus(row.status)) continue;
		feedbackByAccount.set(row.accountId, row.id);
		feedbackRunIds.push(row.id);
	}

	const snapshotsByRun = new Map<number, number[]>();
	if (feedbackRunIds.length > 0) {
		const rows = db
			.select({
				runId: feedbackRunQuestions.runId,
				questionId: feedbackRunQuestions.questionId
			})
			.from(feedbackRunQuestions)
			.where(inArray(feedbackRunQuestions.runId, feedbackRunIds))
			.all();
		for (const row of rows) {
			const snapshot = snapshotsByRun.get(row.runId);
			if (snapshot) snapshot.push(row.questionId);
			else snapshotsByRun.set(row.runId, [row.questionId]);
		}
	}
	const feedbackReplies = groupRepliesByRun(
		feedbackRunIds.length === 0
			? []
			: db
					.select({
						runId: feedbackReplyChoices.runId,
						questionId: feedbackReplyChoices.questionId,
						optionId: feedbackReplyChoices.optionId
					})
					.from(feedbackReplyChoices)
					.where(inArray(feedbackReplyChoices.runId, feedbackRunIds))
					.all(),
		optionCorrect
	);

	return learners.map((learner): AdminQuizLearnerRow => {
		const runs = blindRunsByAccount.get(learner.id);
		let rating: number | null = null;
		let blindResult: AdminQuizBlindResult | null = null;
		if (runs?.completed !== undefined) {
			const stats = runStats(
				blindReplies.get(runs.completed),
				questionIds,
				expectedReplies,
				blindMarkers.get(runs.completed)
			);
			blindResult = {
				right: stats.right,
				failed: stats.failed,
				total: questionIds.length
			};
			rating = quizRating({ correct: stats.right, total: questionIds.length });
		}

		let openBlindRun: AdminQuizOpenBlindRun | null = null;
		if (runs?.incomplete !== undefined) {
			const stats = runStats(
				blindReplies.get(runs.incomplete),
				questionIds,
				expectedReplies,
				blindMarkers.get(runs.incomplete)
			);
			openBlindRun = { answered: stats.answered, total: questionIds.length };
		}

		let feedbackRun: AdminQuizFeedbackRun | null = null;
		const feedbackRunId = feedbackByAccount.get(learner.id);
		if (feedbackRunId !== undefined) {
			const snapshotIds = snapshotsByRun.get(feedbackRunId) ?? [];
			const stats = runStats(
				feedbackReplies.get(feedbackRunId),
				snapshotIds,
				expectedReplies
			);
			feedbackRun = { right: stats.right, wrong: stats.failed, total: snapshotIds.length };
		}

		return {
			telegramId: learner.telegramId,
			displayName: learner.displayName,
			group: learner.group,
			rating,
			blindResult,
			openBlindRun,
			feedbackRun
		};
	});
}

/** Groups stored choices with whether every reply for the Question is right. */
function groupRepliesByRun(
	rows: readonly ReplyRow[],
	optionCorrect: ReadonlyMap<number, boolean>
): RepliesByRun {
	const byRun: RepliesByRun = new Map();

	for (const row of rows) {
		let byQuestion = byRun.get(row.runId);
		if (!byQuestion) {
			byQuestion = new Map();
			byRun.set(row.runId, byQuestion);
		}

		const correct = optionCorrect.get(row.optionId) === true;
		const group = byQuestion.get(row.questionId);
		if (group) {
			group.count += 1;
			group.allCorrect = group.allCorrect && correct;
		} else {
			byQuestion.set(row.questionId, { count: 1, allCorrect: correct });
		}
	}

	return byRun;
}

/**
 * Counts fully replied Questions, or Don't know markers, over the given
 * Questions. A Don't know marker counts as answered and failed; a Question
 * without a complete reply or marker is unanswered and excluded from failure.
 */
function runStats(
	replies: Map<number, ReplyGroup> | undefined,
	questionIds: readonly number[],
	expectedReplies: ReadonlyMap<number, number>,
	marked?: ReadonlySet<number>
): { answered: number; right: number; failed: number } {
	let answered = 0;
	let right = 0;
	let failed = 0;

	for (const questionId of questionIds) {
		const group = replies?.get(questionId);
		const expected = expectedReplies.get(questionId) ?? 1;
		const isMarked = marked?.has(questionId) ?? false;
		if (!isMarked && (!group || group.count < expected)) continue;

		answered += 1;
		if (!isMarked && group?.allCorrect) right += 1;
		else failed += 1;
	}

	return { answered, right, failed };
}

export type SaveAdminQuizNameResult =
	| { status: 'ok'; quiz: AdminQuizSummary }
	| { status: 'not-found' };

/**
 * Saves a Quiz display name and sets `admin_touched` in one update. The flag is
 * set even for a no-op save; no Blind or Feedback reply is touched.
 */
export function saveAdminQuizName(
	db: SusaninDatabase,
	input: { code: string; name: string }
): SaveAdminQuizNameResult {
	const saved = db
		.update(quizzes)
		.set({ name: input.name, adminTouched: true })
		.where(eq(quizzes.code, input.code))
		.returning(quizSummaryColumns)
		.get();
	if (!saved) return { status: 'not-found' };

	return { status: 'ok', quiz: saved };
}
