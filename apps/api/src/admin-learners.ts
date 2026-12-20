import { and, eq, inArray } from 'drizzle-orm';
import {
	isQuizRunStatus,
	quizRating,
	type AdminLearnerFeedbackStatus,
	type AdminLearnerListResponse,
	type AdminLearnerListRow,
	type AdminLearnerQuizStatus,
	type AdminLearnerSummary
} from '@susanin/shared';
import { findGroupedAccount, loadGroupedAccounts } from './admin-accounts';
import type { SusaninDatabase } from './db';
import { blindRuns, feedbackRuns, quizzes } from './db/schema';
import { expectedRepliesByQuestion, loadDontKnowsByRun, loadStoredQuestions } from './quiz-runs';
import { loadBlindReplyGroups, runStats } from './quiz-stats';

/** Every account that has chosen a Group, ordered by display name then Telegram id. */
export function loadAdminLearnerList(db: SusaninDatabase): AdminLearnerListResponse {
	const learners = loadGroupedAccounts(db).map(
		(account): AdminLearnerListRow => ({
			telegramId: account.telegramId,
			displayName: account.displayName,
			group: account.group
		})
	);

	return { learners };
}

export type LoadAdminLearnerSummaryResult =
	| { status: 'ok'; summary: AdminLearnerSummary }
	| { status: 'not-found' };

type LearnerBlindRuns = { completed?: number; incomplete?: boolean };

/**
 * One grouped learner's summary across every installed Quiz: Blind Run status,
 * Rating when a completed Blind Result exists, and Feedback Run status. Every
 * Quiz row is derived on read with no per-Question breakdown.
 */
export function loadAdminLearnerSummary(
	db: SusaninDatabase,
	telegramId: number
): LoadAdminLearnerSummaryResult {
	const account = findGroupedAccount(db, telegramId);
	if (!account) return { status: 'not-found' };

	const learner = {
		telegramId: account.telegramId,
		displayName: account.displayName,
		group: account.group
	};

	const quizRows = db
		.select({ id: quizzes.id, code: quizzes.code, name: quizzes.name })
		.from(quizzes)
		.orderBy(quizzes.code)
		.all();
	if (quizRows.length === 0) {
		return { status: 'ok', summary: { learner, quizzes: [] } };
	}

	const quizIds = quizRows.map((quiz) => quiz.id);
	const blindRunsByQuiz = loadLearnerBlindRuns(db, account.id, quizIds);
	const completedRunIds: number[] = [];
	for (const runs of blindRunsByQuiz.values()) {
		if (runs.completed !== undefined) completedRunIds.push(runs.completed);
	}
	const blindReplies = loadBlindReplyGroups(db, completedRunIds);
	const blindMarkers = loadDontKnowsByRun(db, completedRunIds);
	const feedbackByQuiz = loadLearnerFeedbackStatus(db, account.id, quizIds);

	return {
		status: 'ok',
		summary: {
			learner,
			quizzes: quizRows.map((quiz) => {
				const runs = blindRunsByQuiz.get(quiz.id);
				const completedRunId = runs?.completed;
				let status: AdminLearnerQuizStatus = 'not-started';
				if (runs?.incomplete) status = 'open';
				else if (completedRunId !== undefined) status = 'completed';

				let rating: number | null = null;
				if (completedRunId !== undefined) {
					const questions = loadStoredQuestions(db, quiz.id);
					const questionIds = questions.map((question) => question.id);
					const stats = runStats(
						blindReplies.get(completedRunId),
						questionIds,
						expectedRepliesByQuestion(questions),
						blindMarkers.get(completedRunId)
					);
					rating = quizRating({
						correct: stats.correct,
						total: questionIds.length
					});
				}

				return {
					code: quiz.code,
					name: quiz.name,
					status,
					rating,
					feedbackStatus: feedbackByQuiz.get(quiz.id) ?? 'none'
				};
			})
		}
	};
}

/** At most one completed and one incomplete Blind Run per Quiz for one learner. */
function loadLearnerBlindRuns(
	db: SusaninDatabase,
	accountId: number,
	quizIds: readonly number[]
): Map<number, LearnerBlindRuns> {
	const rows = db
		.select({ id: blindRuns.id, quizId: blindRuns.quizId, status: blindRuns.status })
		.from(blindRuns)
		.where(and(eq(blindRuns.accountId, accountId), inArray(blindRuns.quizId, [...quizIds])))
		.all();

	const byQuiz = new Map<number, LearnerBlindRuns>();
	for (const row of rows) {
		if (!isQuizRunStatus(row.status)) continue;
		const runs = byQuiz.get(row.quizId) ?? {};
		if (row.status === 'completed') runs.completed = row.id;
		else runs.incomplete = true;
		byQuiz.set(row.quizId, runs);
	}
	return byQuiz;
}

/** One Feedback Run per Quiz for one learner, mapped to its summary status. */
function loadLearnerFeedbackStatus(
	db: SusaninDatabase,
	accountId: number,
	quizIds: readonly number[]
): Map<number, AdminLearnerFeedbackStatus> {
	const rows = db
		.select({ quizId: feedbackRuns.quizId, status: feedbackRuns.status })
		.from(feedbackRuns)
		.where(
			and(eq(feedbackRuns.accountId, accountId), inArray(feedbackRuns.quizId, [...quizIds]))
		)
		.all();

	const byQuiz = new Map<number, AdminLearnerFeedbackStatus>();
	for (const row of rows) {
		if (!isQuizRunStatus(row.status)) continue;
		byQuiz.set(row.quizId, row.status === 'incomplete' ? 'open' : 'completed');
	}
	return byQuiz;
}
