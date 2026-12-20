import { and, eq, inArray } from 'drizzle-orm';
import {
	isGroup,
	isQuizRunStatus,
	questionSlotPositions,
	quizRating,
	type AdminQuizAnswerMark,
	type AdminQuizBlindResult,
	type AdminQuizBlindResultBlock,
	type AdminQuizBlindResultQuestion,
	type AdminQuizDetail,
	type AdminQuizFeedbackQuestion,
	type AdminQuizFeedbackRun,
	type AdminQuizFeedbackRunBlock,
	type AdminQuizLearnerDetail,
	type AdminQuizLearnerRow,
	type AdminQuizListResponse,
	type AdminQuizOpenBlindRun,
	type AdminQuizOpenBlindRunBlock,
	type AdminQuizOpenBlindRunQuestion,
	type AdminQuizQuestionSummary,
	type AdminQuizSlotResult,
	type AdminQuizSummary,
	type Group
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { accounts, blindRuns, feedbackRuns, quizzes } from './db/schema';
import { loadDontKnowsByRun, loadStoredQuestions, type StoredQuestion } from './quiz-runs';
import {
	loadBlindReplyDetails,
	loadBlindReplyGroups,
	loadFeedbackReplyDetails,
	loadFeedbackReplyGroups,
	loadFeedbackSnapshots,
	runStats,
	type ReplyChoiceDetail,
	type ReplyChoiceDetailsByRun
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

type BlindRunDetailRow = {
	id: number;
	status: 'incomplete' | 'completed';
	startedAt: number;
	completedAt: number | null;
};

type FeedbackRunDetailRow = {
	id: number;
	status: 'incomplete' | 'completed';
	startedAt: number;
	completedAt: number | null;
};

/** At most one open and one completed Blind Run for one learner and Quiz. */
function loadBlindRunDetailRows(
	db: SusaninDatabase,
	quizId: number,
	accountId: number
): { completed?: BlindRunDetailRow; incomplete?: BlindRunDetailRow } {
	const rows = db
		.select({
			id: blindRuns.id,
			status: blindRuns.status,
			startedAt: blindRuns.startedAt,
			completedAt: blindRuns.completedAt
		})
		.from(blindRuns)
		.where(and(eq(blindRuns.quizId, quizId), eq(blindRuns.accountId, accountId)))
		.all();

	const runs: { completed?: BlindRunDetailRow; incomplete?: BlindRunDetailRow } = {};
	for (const row of rows) {
		if (!isQuizRunStatus(row.status)) continue;
		const run: BlindRunDetailRow = {
			id: row.id,
			status: row.status,
			startedAt: row.startedAt,
			completedAt: row.completedAt
		};
		if (row.status === 'completed') runs.completed = run;
		else runs.incomplete = run;
	}
	return runs;
}

function loadFeedbackRunDetailRow(
	db: SusaninDatabase,
	quizId: number,
	accountId: number
): FeedbackRunDetailRow | null {
	const row = db
		.select({
			id: feedbackRuns.id,
			status: feedbackRuns.status,
			startedAt: feedbackRuns.startedAt,
			completedAt: feedbackRuns.completedAt
		})
		.from(feedbackRuns)
		.where(and(eq(feedbackRuns.quizId, quizId), eq(feedbackRuns.accountId, accountId)))
		.get();
	if (!row || !isQuizRunStatus(row.status)) return null;
	return {
		id: row.id,
		status: row.status,
		startedAt: row.startedAt,
		completedAt: row.completedAt
	};
}

function findRosterAccount(db: SusaninDatabase, telegramId: number): RosterAccount | null {
	const row = db
		.select({
			id: accounts.id,
			telegramId: accounts.telegramId,
			displayName: accounts.displayName,
			groupName: accounts.groupName
		})
		.from(accounts)
		.where(eq(accounts.telegramId, telegramId))
		.get();
	if (!row || !isGroup(row.groupName)) return null;
	return {
		id: row.id,
		telegramId: row.telegramId,
		displayName: row.displayName,
		group: row.groupName
	};
}

type SlotExpectation = { slot: number | null; correctAnswer: string };

/** Each Slot's correct answer, or one Slot-less whole answer with a null Slot. */
function slotExpectations(question: StoredQuestion): SlotExpectation[] {
	if (question.slots.length === 0) {
		const correct = question.wholeOptions.find((option) => option.isCorrect);
		return [{ slot: null, correctAnswer: correct?.text ?? '' }];
	}
	return question.slots.map((slot) => ({ slot: slot.position, correctAnswer: slot.answer }));
}

function hasCompleteReply(
	question: StoredQuestion,
	choices: readonly ReplyChoiceDetail[] | undefined
): boolean {
	if (!choices) return false;
	const expected = questionSlotPositions(question);
	if (choices.length !== expected.length) return false;
	return expected.every((slot) =>
		choices.some((choice) => choice.slotPosition === slot)
	);
}

function slotResults(
	question: StoredQuestion,
	choices: readonly ReplyChoiceDetail[] | undefined,
	markFor: (choice: ReplyChoiceDetail | undefined) => AdminQuizAnswerMark
): AdminQuizSlotResult[] {
	return slotExpectations(question).map(({ slot, correctAnswer }) => {
		const choice = choices?.find((candidate) => candidate.slotPosition === slot);
		return {
			slot,
			chosenOption: choice?.optionText ?? null,
			correctAnswer,
			mark: markFor(choice)
		};
	});
}

function blindResultQuestion(
	question: StoredQuestion,
	choices: readonly ReplyChoiceDetail[] | undefined,
	dontKnow: boolean,
	run: BlindRunDetailRow
): AdminQuizBlindResultQuestion {
	const status: AdminQuizBlindResultQuestion['status'] = dontKnow
		? 'dont-know'
		: !hasCompleteReply(question, choices)
			? 'unanswered'
			: choices!.every((choice) => choice.optionCorrect)
				? 'right'
				: 'wrong';

	return {
		number: question.number,
		text: question.text,
		status,
		startedAt: run.startedAt,
		completedAt: run.completedAt,
		slots: slotResults(question, choices, (choice) => {
			if (status === 'unanswered') return 'unanswered';
			if (status === 'dont-know') return 'wrong';
			return choice?.optionCorrect ? 'right' : 'wrong';
		})
	};
}

function openBlindRunQuestion(
	question: StoredQuestion,
	choices: readonly ReplyChoiceDetail[] | undefined,
	dontKnow: boolean
): AdminQuizOpenBlindRunQuestion {
	const status: AdminQuizOpenBlindRunQuestion['status'] =
		dontKnow || hasCompleteReply(question, choices) ? 'answered' : 'unanswered';

	return {
		number: question.number,
		text: question.text,
		status,
		dontKnow,
		choices: dontKnow
			? []
			: (choices ?? []).map((choice) => ({
					slot: choice.slotPosition,
					text: choice.optionText
				}))
	};
}

function feedbackQuestion(
	question: StoredQuestion,
	choices: readonly ReplyChoiceDetail[] | undefined
): AdminQuizFeedbackQuestion {
	const status: AdminQuizFeedbackQuestion['status'] = !hasCompleteReply(question, choices)
		? 'unanswered'
		: choices!.every((choice) => choice.optionCorrect)
			? 'right'
			: 'wrong';

	return {
		number: question.number,
		text: question.text,
		status,
		slots: slotResults(question, choices, (choice) => {
			if (status === 'unanswered') return 'unanswered';
			return choice?.optionCorrect ? 'right' : 'wrong';
		})
	};
}

export type LoadAdminQuizLearnerDetailResult =
	| { status: 'ok'; detail: AdminQuizLearnerDetail }
	| { status: 'quiz-not-found' }
	| { status: 'learner-not-found' };

/**
 * One grouped learner's three read-only stats blocks for one Quiz. Completed
 * Blind Results cover the currently installed Questions, the open Blind Run
 * exposes only progress and chosen Option texts, and the Feedback block covers
 * its own snapshot and never changes Rating. No attempt history is returned.
 */
export function loadAdminQuizLearnerDetail(
	db: SusaninDatabase,
	input: { code: string; telegramId: number }
): LoadAdminQuizLearnerDetailResult {
	const quiz = db
		.select({ id: quizzes.id, ...quizSummaryColumns })
		.from(quizzes)
		.where(eq(quizzes.code, input.code))
		.get();
	if (!quiz) return { status: 'quiz-not-found' };

	const learner = findRosterAccount(db, input.telegramId);
	if (!learner) return { status: 'learner-not-found' };

	const { id: quizId, ...summary } = quiz;
	const questions = loadStoredQuestions(db, quizId);

	const blindRuns = loadBlindRunDetailRows(db, quizId, learner.id);
	const blindRunIds = [blindRuns.completed?.id, blindRuns.incomplete?.id].filter(
		(runId): runId is number => runId !== undefined
	);
	const blindReplies = loadBlindReplyDetails(db, blindRunIds);
	const blindMarkers = loadDontKnowsByRun(db, blindRunIds);

	const feedbackRow = loadFeedbackRunDetailRow(db, quizId, learner.id);
	const feedbackRunIds = feedbackRow ? [feedbackRow.id] : [];
	const feedbackSnapshots = loadFeedbackSnapshots(db, feedbackRunIds);
	const feedbackReplies = loadFeedbackReplyDetails(db, feedbackRunIds);

	const blindResult = buildBlindResultBlock(
		questions,
		blindRuns.completed,
		blindReplies,
		blindMarkers
	);
	const openBlindRun = buildOpenBlindRunBlock(
		questions,
		blindRuns.incomplete,
		blindReplies,
		blindMarkers
	);
	const feedbackRun = buildFeedbackRunBlock(
		questions,
		feedbackRow,
		feedbackReplies,
		feedbackSnapshots
	);

	return {
		status: 'ok',
		detail: {
			quiz: summary,
			learner: {
				telegramId: learner.telegramId,
				displayName: learner.displayName,
				group: learner.group
			},
			blindResult,
			openBlindRun,
			feedbackRun
		}
	};
}

function buildBlindResultBlock(
	questions: readonly StoredQuestion[],
	run: BlindRunDetailRow | undefined,
	replies: ReplyChoiceDetailsByRun,
	markers: ReturnType<typeof loadDontKnowsByRun>
): AdminQuizBlindResultBlock | null {
	if (!run) return null;

	const runReplies = replies.get(run.id);
	const runMarkers = markers.get(run.id);
	const resultQuestions = questions.map((question) =>
		blindResultQuestion(
			question,
			runReplies?.get(question.id),
			runMarkers?.has(question.id) ?? false,
			run
		)
	);
	const right = resultQuestions.filter((question) => question.status === 'right').length;
	const failed = resultQuestions.filter(
		(question) => question.status === 'wrong' || question.status === 'dont-know'
	).length;
	const total = questions.length;

	return {
		right,
		failed,
		total,
		rating: quizRating({ correct: right, total }),
		startedAt: run.startedAt,
		completedAt: run.completedAt,
		questions: resultQuestions
	};
}

function buildOpenBlindRunBlock(
	questions: readonly StoredQuestion[],
	run: BlindRunDetailRow | undefined,
	replies: ReplyChoiceDetailsByRun,
	markers: ReturnType<typeof loadDontKnowsByRun>
): AdminQuizOpenBlindRunBlock | null {
	if (!run) return null;

	const runReplies = replies.get(run.id);
	const runMarkers = markers.get(run.id);
	const openQuestions = questions.map((question) =>
		openBlindRunQuestion(
			question,
			runReplies?.get(question.id),
			runMarkers?.has(question.id) ?? false
		)
	);
	const answered = openQuestions.filter((question) => question.status === 'answered').length;

	return {
		answered,
		total: questions.length,
		startedAt: run.startedAt,
		questions: openQuestions
	};
}

function buildFeedbackRunBlock(
	questions: readonly StoredQuestion[],
	run: FeedbackRunDetailRow | null,
	replies: ReplyChoiceDetailsByRun,
	snapshots: ReturnType<typeof loadFeedbackSnapshots>
): AdminQuizFeedbackRunBlock | null {
	if (!run) return null;

	const snapshot = new Set(snapshots.get(run.id) ?? []);
	const snapshotQuestions = questions.filter((question) => snapshot.has(question.id));
	const runReplies = replies.get(run.id);
	const feedbackQuestions = snapshotQuestions.map((question) =>
		feedbackQuestion(question, runReplies?.get(question.id))
	);
	const right = feedbackQuestions.filter((question) => question.status === 'right').length;
	const wrong = feedbackQuestions.filter((question) => question.status === 'wrong').length;

	return {
		right,
		wrong,
		total: snapshotQuestions.length,
		startedAt: run.startedAt,
		completedAt: run.completedAt,
		questions: feedbackQuestions
	};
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
