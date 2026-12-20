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
type ReplyChoiceTable = typeof blindReplyChoices | typeof feedbackReplyChoices;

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

/** Stored replies from one choice table with Option correctness, grouped by Run and Question. */
function loadReplyGroups(
	db: SusaninDatabase,
	table: ReplyChoiceTable,
	runIds: readonly number[]
): RepliesByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({
			runId: table.runId,
			questionId: table.questionId,
			correct: quizOptions.isCorrect
		})
		.from(table)
		.innerJoin(quizOptions, eq(quizOptions.id, table.optionId))
		.where(inArray(table.runId, [...runIds]))
		.all();

	return groupRepliesByRun(rows);
}

/** Stored Blind replies with Option correctness, grouped by Run and Question id. */
export function loadBlindReplyGroups(
	db: SusaninDatabase,
	runIds: readonly number[]
): RepliesByRun {
	return loadReplyGroups(db, blindReplyChoices, runIds);
}

/** Stored Feedback replies with Option correctness, grouped by Run and Question id. */
export function loadFeedbackReplyGroups(
	db: SusaninDatabase,
	runIds: readonly number[]
): RepliesByRun {
	return loadReplyGroups(db, feedbackReplyChoices, runIds);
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

/** Stored replies from one choice table with Option text, correctness and Slot position. */
function loadReplyDetails(
	db: SusaninDatabase,
	table: ReplyChoiceTable,
	runIds: readonly number[]
): ReplyChoiceDetailsByRun {
	if (runIds.length === 0) return new Map();

	const rows = db
		.select({
			runId: table.runId,
			questionId: table.questionId,
			slotPosition: quizSlots.position,
			optionText: quizOptions.text,
			optionCorrect: quizOptions.isCorrect
		})
		.from(table)
		.innerJoin(quizOptions, eq(quizOptions.id, table.optionId))
		.leftJoin(quizSlots, eq(quizSlots.id, table.slotId))
		.where(inArray(table.runId, [...runIds]))
		.orderBy(table.runId, table.questionId, quizSlots.position)
		.all();

	return groupReplyDetails(rows);
}

/** Stored Blind replies with Option text, correctness and Slot position, grouped by Run and Question. */
export function loadBlindReplyDetails(
	db: SusaninDatabase,
	runIds: readonly number[]
): ReplyChoiceDetailsByRun {
	return loadReplyDetails(db, blindReplyChoices, runIds);
}

/** Stored Feedback replies with Option text, correctness and Slot position, grouped by Run and Question. */
export function loadFeedbackReplyDetails(
	db: SusaninDatabase,
	runIds: readonly number[]
): ReplyChoiceDetailsByRun {
	return loadReplyDetails(db, feedbackReplyChoices, runIds);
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
