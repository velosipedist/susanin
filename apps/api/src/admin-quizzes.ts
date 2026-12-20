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
import { accounts, blindRuns, feedbackRuns, quizzes } from './db/schema';
import { loadDontKnowsByRun, loadStoredQuestions, type StoredQuestion } from './quiz-runs';
import {
	loadBlindReplyGroups,
	loadFeedbackReplyGroups,
	loadFeedbackSnapshots,
	runStats
} from './quiz-stats';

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

type RosterAccount = {
	id: number;
	telegramId: number;
	displayName: string;
	group: Group;
};

/** Every account that has chosen a Group, ordered by display name then Telegram id. */
function loadRosterAccounts(db: SusaninDatabase): RosterAccount[] {
	const rows = db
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
	for (const row of rows) {
		if (!isGroup(row.groupName)) continue;
		learners.push({
			id: row.id,
			telegramId: row.telegramId,
			displayName: row.displayName,
			group: row.groupName
		});
	}
	return learners;
}

type AccountBlindRuns = { completed?: number; incomplete?: number };

/** At most one open and one completed Blind Run per learner and Quiz, keyed by Account id. */
function loadRosterBlindRuns(
	db: SusaninDatabase,
	quizId: number,
	accountIds: readonly number[]
): { byAccount: Map<number, AccountBlindRuns>; runIds: number[] } {
	const rows = db
		.select({ id: blindRuns.id, accountId: blindRuns.accountId, status: blindRuns.status })
		.from(blindRuns)
		.where(and(eq(blindRuns.quizId, quizId), inArray(blindRuns.accountId, [...accountIds])))
		.all();

	const byAccount = new Map<number, AccountBlindRuns>();
	const runIds: number[] = [];
	for (const row of rows) {
		if (!isQuizRunStatus(row.status)) continue;
		runIds.push(row.id);
		const runs = byAccount.get(row.accountId) ?? {};
		if (row.status === 'completed') runs.completed = row.id;
		else runs.incomplete = row.id;
		byAccount.set(row.accountId, runs);
	}
	return { byAccount, runIds };
}

/** One Feedback Run per learner and Quiz, keyed by Account id. */
function loadRosterFeedbackRuns(
	db: SusaninDatabase,
	quizId: number,
	accountIds: readonly number[]
): { byAccount: Map<number, number>; runIds: number[] } {
	const rows = db
		.select({ id: feedbackRuns.id, accountId: feedbackRuns.accountId, status: feedbackRuns.status })
		.from(feedbackRuns)
		.where(and(eq(feedbackRuns.quizId, quizId), inArray(feedbackRuns.accountId, [...accountIds])))
		.all();

	const byAccount = new Map<number, number>();
	const runIds: number[] = [];
	for (const row of rows) {
		if (!isQuizRunStatus(row.status)) continue;
		byAccount.set(row.accountId, row.id);
		runIds.push(row.id);
	}
	return { byAccount, runIds };
}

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
	const learners = loadRosterAccounts(db);
	if (learners.length === 0) return [];

	const accountIds = learners.map((learner) => learner.id);
	const questionIds = questions.map((question) => question.id);
	const expectedReplies = new Map(
		questions.map((question) => [
			question.id,
			question.slots.length === 0 ? 1 : question.slots.length
		])
	);

	const { byAccount: blindRunsByAccount, runIds: blindRunIds } = loadRosterBlindRuns(
		db,
		quizId,
		accountIds
	);
	const blindReplies = loadBlindReplyGroups(db, blindRunIds);
	const blindMarkers = loadDontKnowsByRun(db, blindRunIds);

	const { byAccount: feedbackByAccount, runIds: feedbackRunIds } = loadRosterFeedbackRuns(
		db,
		quizId,
		accountIds
	);
	const snapshotsByRun = loadFeedbackSnapshots(db, feedbackRunIds);
	const feedbackReplies = loadFeedbackReplyGroups(db, feedbackRunIds);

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
				right: stats.correct,
				failed: stats.failed,
				total: questionIds.length
			};
			rating = quizRating({ correct: stats.correct, total: questionIds.length });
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
			feedbackRun = { right: stats.correct, wrong: stats.failed, total: snapshotIds.length };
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
