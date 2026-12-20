import { eq, inArray } from 'drizzle-orm';
import type { SusaninDatabase } from './db';
import {
	blindReplyChoices,
	feedbackReplyChoices,
	feedbackRunQuestions,
	quizOptions,
	quizSlots
} from './db/schema';

export type ReplyGroup = { count: number; allCorrect: boolean };
export type RepliesByQuestion = Map<number, ReplyGroup>;
export type RepliesByRun = Map<number, RepliesByQuestion>;

type ReplyOutcomeRow = { runId: number; questionId: number; correct: boolean };

export type RunStats = {
	/** Questions resolved by a complete reply or a Don't know marker. */
	answered: number;
	/** Answered Questions whose every reply was right; a marker is never right. */
	correct: number;
	/** Answered Questions with a wrong reply or a Don't know marker. */
	failed: number;
};

/** Groups stored reply outcomes by Run and Question, tracking count and all-right. */
function groupRepliesByRun(rows: readonly ReplyOutcomeRow[]): RepliesByRun {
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

/** Stored Blind replies with Option correctness, grouped by Run and Question id. */
export function loadBlindReplyGroups(
	db: SusaninDatabase,
	runIds: readonly number[]
): RepliesByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({
			runId: blindReplyChoices.runId,
			questionId: blindReplyChoices.questionId,
			correct: quizOptions.isCorrect
		})
		.from(blindReplyChoices)
		.innerJoin(quizOptions, eq(quizOptions.id, blindReplyChoices.optionId))
		.where(inArray(blindReplyChoices.runId, [...runIds]))
		.all();

	return groupRepliesByRun(rows);
}

/** Stored Feedback replies with Option correctness, grouped by Run and Question id. */
export function loadFeedbackReplyGroups(
	db: SusaninDatabase,
	runIds: readonly number[]
): RepliesByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({
			runId: feedbackReplyChoices.runId,
			questionId: feedbackReplyChoices.questionId,
			correct: quizOptions.isCorrect
		})
		.from(feedbackReplyChoices)
		.innerJoin(quizOptions, eq(quizOptions.id, feedbackReplyChoices.optionId))
		.where(inArray(feedbackReplyChoices.runId, [...runIds]))
		.all();

	return groupRepliesByRun(rows);
}

/** One stored reply choice with its Option text and correctness, never sent in open-run payloads. */
export type ReplyChoiceDetail = {
	slotPosition: number | null;
	optionText: string;
	optionCorrect: boolean;
};

export type ReplyChoicesByQuestion = Map<number, ReplyChoiceDetail[]>;
export type ReplyChoiceDetailsByRun = Map<number, ReplyChoicesByQuestion>;

type DetailedReplyRow = {
	runId: number;
	questionId: number;
	slotPosition: number | null;
	optionText: string;
	optionCorrect: boolean;
};

function groupReplyDetails(rows: readonly DetailedReplyRow[]): ReplyChoiceDetailsByRun {
	const byRun: ReplyChoiceDetailsByRun = new Map();
	for (const row of rows) {
		let byQuestion = byRun.get(row.runId);
		if (!byQuestion) {
			byQuestion = new Map();
			byRun.set(row.runId, byQuestion);
		}
		const detail: ReplyChoiceDetail = {
			slotPosition: row.slotPosition,
			optionText: row.optionText,
			optionCorrect: row.optionCorrect
		};
		const choices = byQuestion.get(row.questionId);
		if (choices) choices.push(detail);
		else byQuestion.set(row.questionId, [detail]);
	}
	return byRun;
}

/** Stored Blind replies with Option text, correctness and Slot position, grouped by Run and Question. */
export function loadBlindReplyDetails(
	db: SusaninDatabase,
	runIds: readonly number[]
): ReplyChoiceDetailsByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({
			runId: blindReplyChoices.runId,
			questionId: blindReplyChoices.questionId,
			slotPosition: quizSlots.position,
			optionText: quizOptions.text,
			optionCorrect: quizOptions.isCorrect
		})
		.from(blindReplyChoices)
		.innerJoin(quizOptions, eq(quizOptions.id, blindReplyChoices.optionId))
		.leftJoin(quizSlots, eq(quizSlots.id, blindReplyChoices.slotId))
		.where(inArray(blindReplyChoices.runId, [...runIds]))
		.orderBy(blindReplyChoices.runId, blindReplyChoices.questionId, quizSlots.position)
		.all();

	return groupReplyDetails(rows);
}

/** Stored Feedback replies with Option text, correctness and Slot position, grouped by Run and Question. */
export function loadFeedbackReplyDetails(
	db: SusaninDatabase,
	runIds: readonly number[]
): ReplyChoiceDetailsByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({
			runId: feedbackReplyChoices.runId,
			questionId: feedbackReplyChoices.questionId,
			slotPosition: quizSlots.position,
			optionText: quizOptions.text,
			optionCorrect: quizOptions.isCorrect
		})
		.from(feedbackReplyChoices)
		.innerJoin(quizOptions, eq(quizOptions.id, feedbackReplyChoices.optionId))
		.leftJoin(quizSlots, eq(quizSlots.id, feedbackReplyChoices.slotId))
		.where(inArray(feedbackReplyChoices.runId, [...runIds]))
		.orderBy(feedbackReplyChoices.runId, feedbackReplyChoices.questionId, quizSlots.position)
		.all();

	return groupReplyDetails(rows);
}

/** Feedback snapshot Question ids grouped by Run id. */
export function loadFeedbackSnapshots(
	db: SusaninDatabase,
	runIds: readonly number[]
): Map<number, number[]> {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({ runId: feedbackRunQuestions.runId, questionId: feedbackRunQuestions.questionId })
		.from(feedbackRunQuestions)
		.where(inArray(feedbackRunQuestions.runId, [...runIds]))
		.all();

	const snapshotsByRun = new Map<number, number[]>();
	for (const row of rows) {
		const snapshot = snapshotsByRun.get(row.runId);
		if (snapshot) snapshot.push(row.questionId);
		else snapshotsByRun.set(row.runId, [row.questionId]);
	}
	return snapshotsByRun;
}

/**
 * Counts fully replied Questions and Don't know markers as answered. A partial
 * Slot reply is not answered yet; a marker is always failed.
 */
export function runStats(
	replies: RepliesByQuestion | undefined,
	questionIds: readonly number[],
	expectedReplies: ReadonlyMap<number, number>,
	marked?: ReadonlySet<number>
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
