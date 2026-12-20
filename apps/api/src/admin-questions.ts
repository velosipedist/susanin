import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AdminQuizQuestionAnswer, AdminQuizQuestionEditor } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import {
	blindDontKnows,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizOptions,
	quizSlots,
	quizzes
} from './db/schema';
import { DISTRACTORS_PER_SET, markersIn } from './quiz/format';
import {
	distractorTextUpdates,
	orderedOptions,
	seedContinuations,
	type ContinuationSeed,
	type OptionTextUpdate,
	type QuizWriter
} from './quiz/persist';
import {
	loadStoredQuestions,
	type StoredOption,
	type StoredQuestion
} from './quiz-runs';

const trimmedNonEmpty = z.string().trim().min(1);

const questionAnswerSchema = z
	.strictObject({
		slot: z.number().int().positive().nullable(),
		answer: trimmedNonEmpty,
		distractors: z.array(trimmedNonEmpty).length(DISTRACTORS_PER_SET)
	})
	.superRefine((answer, ctx) => {
		const seen = new Set<string>();
		for (const [index, distractor] of answer.distractors.entries()) {
			if (distractor === answer.answer) {
				ctx.addIssue({
					code: 'custom',
					path: ['distractors', index],
					message: 'Distractor must differ from the correct answer'
				});
			}
			if (seen.has(distractor)) {
				ctx.addIssue({
					code: 'custom',
					path: ['distractors', index],
					message: 'duplicate Distractor'
				});
			}
			seen.add(distractor);
		}
	});

/**
 * The Question editor save body. Only answers and Distractors are accepted;
 * every read-only Question field is refused as an unknown key before reaching
 * the database.
 */
export const questionSaveBodySchema = z.strictObject({
	answers: z.array(questionAnswerSchema).min(1)
});

export type LoadAdminQuizQuestionResult =
	| { status: 'ok'; question: AdminQuizQuestionEditor }
	| { status: 'quiz-not-found' }
	| { status: 'question-not-found' };

export type SaveAdminQuizQuestionResult =
	| { status: 'ok'; question: AdminQuizQuestionEditor; repliesReset: number }
	| { status: 'quiz-not-found' }
	| { status: 'question-not-found' }
	| { status: 'invalid' };

/** Reads one Question as read-only identity and shape plus editable answer sets. */
export function loadAdminQuizQuestion(
	db: SusaninDatabase,
	input: { code: string; number: number }
): LoadAdminQuizQuestionResult {
	const quiz = db
		.select({ id: quizzes.id, code: quizzes.code })
		.from(quizzes)
		.where(eq(quizzes.code, input.code))
		.get();
	if (!quiz) return { status: 'quiz-not-found' };

	const question = loadStoredQuestions(db, quiz.id).find(
		(candidate) => candidate.number === input.number
	);
	if (!question) return { status: 'question-not-found' };

	return { status: 'ok', question: toQuestionEditor(quiz.code, question) };
}

/**
 * Saves one Question's answers and Distractors in one transaction with the
 * Admin-touched flag. A changed correct answer resets only that Question and
 * its replies; a Distractor-only edit updates Option rows in place.
 */
export function saveAdminQuizQuestion(
	db: SusaninDatabase,
	input: { code: string; number: number; answers: AdminQuizQuestionAnswer[] }
): SaveAdminQuizQuestionResult {
	const quiz = db
		.select({ id: quizzes.id, code: quizzes.code })
		.from(quizzes)
		.where(eq(quizzes.code, input.code))
		.get();
	if (!quiz) return { status: 'quiz-not-found' };

	const question = loadStoredQuestions(db, quiz.id).find(
		(candidate) => candidate.number === input.number
	);
	if (!question) return { status: 'question-not-found' };
	if (!answersMatchStructure(question, input.answers)) return { status: 'invalid' };

	const answerChanged = answerStructureChanged(question, input.answers);
	const repliesReset = answerChanged ? countQuestionReplies(db, question.id) : 0;
	const feedbackRunIdsToRemove = answerChanged
		? feedbackRunIdsBecomingEmpty(db, question.id)
		: [];
	const continuationSeeds = answerChanged ? continuationSeedsForReset(db, quiz.id) : [];
	const optionTextUpdates = answerChanged
		? []
		: collectDistractorUpdates(question, input.answers);
	const startedAt = Date.now();

	db.transaction((tx) => {
		tx.update(quizzes)
			.set({ adminTouched: true })
			.where(eq(quizzes.id, quiz.id))
			.run();

		if (answerChanged) {
			tx.delete(blindDontKnows)
				.where(eq(blindDontKnows.questionId, question.id))
				.run();
			tx.delete(feedbackRunQuestions)
				.where(eq(feedbackRunQuestions.questionId, question.id))
				.run();
			if (feedbackRunIdsToRemove.length > 0) {
				tx.delete(feedbackRuns)
					.where(inArray(feedbackRuns.id, feedbackRunIdsToRemove))
					.run();
			}
			rebuildQuestionSets(tx, quiz.code, question, input.answers);
			seedContinuations(tx, quiz.id, continuationSeeds, startedAt);
			return;
		}

		for (const update of optionTextUpdates) {
			tx.update(quizOptions)
				.set({ text: update.text })
				.where(eq(quizOptions.id, update.optionId))
				.run();
		}
	});

	const saved = loadStoredQuestions(db, quiz.id).find(
		(candidate) => candidate.number === input.number
	);
	if (!saved) return { status: 'question-not-found' };

	return {
		status: 'ok',
		question: toQuestionEditor(quiz.code, saved),
		repliesReset
	};
}

function toQuestionEditor(quizCode: string, question: StoredQuestion): AdminQuizQuestionEditor {
	const answers: AdminQuizQuestionAnswer[] =
		question.slots.length === 0
			? [
					{
						slot: null,
						answer:
							question.wholeOptions.find((option) => option.isCorrect)?.text ?? '',
						distractors: question.wholeOptions
							.filter((option) => !option.isCorrect)
							.map((option) => option.text)
					}
				]
			: question.slots.map((slot) => ({
					slot: slot.position,
					answer: slot.answer,
					distractors: slot.options
						.filter((option) => !option.isCorrect)
						.map((option) => option.text)
				}));

	return {
		quizCode,
		number: question.number,
		text: question.text,
		markers: markersIn(question.text),
		shape: question.slots.length === 0 ? 'slot-less' : 'slotted',
		slotCount: question.slots.length,
		slots: question.slots.map((slot) => slot.position),
		answers
	};
}

function expectedSlots(question: StoredQuestion): (number | null)[] {
	return question.slots.length === 0 ? [null] : question.slots.map((slot) => slot.position);
}

/** Refuses Slot add, remove, reorder, or a change of slotted versus Slot-less shape. */
function answersMatchStructure(
	question: StoredQuestion,
	answers: readonly AdminQuizQuestionAnswer[]
): boolean {
	const expected = expectedSlots(question);
	if (answers.length !== expected.length) return false;
	return expected.every((slot, index) => answers[index]?.slot === slot);
}

function correctOptionOf(options: readonly StoredOption[]): StoredOption | null {
	if (options.length !== 4) return null;
	const correct = options.filter((option) => option.isCorrect);
	return correct.length === 1 ? correct[0] : null;
}

/** True when the correct answer structure changes or stored Options are malformed. */
function answerStructureChanged(
	question: StoredQuestion,
	answers: readonly AdminQuizQuestionAnswer[]
): boolean {
	if (question.slots.length === 0) {
		const correct = correctOptionOf(question.wholeOptions);
		return !correct || correct.text !== answers[0]!.answer;
	}

	for (const slot of question.slots) {
		const correct = correctOptionOf(slot.options);
		const submitted = answers.find((answer) => answer.slot === slot.position);
		if (!submitted || !correct || correct.text !== slot.answer) return true;
		if (slot.answer !== submitted.answer) return true;
	}
	return false;
}

function countQuestionReplies(db: SusaninDatabase, questionId: number): number {
	const blindReplies = db
		.select({ total: sql<number>`count(*)` })
		.from(blindReplyChoices)
		.where(eq(blindReplyChoices.questionId, questionId))
		.get();
	const markers = db
		.select({ total: sql<number>`count(*)` })
		.from(blindDontKnows)
		.where(eq(blindDontKnows.questionId, questionId))
		.get();
	const feedbackReplies = db
		.select({ total: sql<number>`count(*)` })
		.from(feedbackReplyChoices)
		.where(eq(feedbackReplyChoices.questionId, questionId))
		.get();

	return (
		Number(blindReplies?.total ?? 0) +
		Number(markers?.total ?? 0) +
		Number(feedbackReplies?.total ?? 0)
	);
}

/** Feedback Runs whose snapshot holds only this Question and becomes empty. */
function feedbackRunIdsBecomingEmpty(db: SusaninDatabase, questionId: number): number[] {
	const affectedRows = db
		.select({ runId: feedbackRunQuestions.runId })
		.from(feedbackRunQuestions)
		.where(eq(feedbackRunQuestions.questionId, questionId))
		.all();
	const affectedRunIds = [...new Set(affectedRows.map((row) => row.runId))];

	return affectedRunIds.filter((runId) => {
		const rows = db
			.select({ questionId: feedbackRunQuestions.questionId })
			.from(feedbackRunQuestions)
			.where(eq(feedbackRunQuestions.runId, runId))
			.all();
		return rows.length === 1;
	});
}

/**
 * A reset Question no longer has any reply, so every completed Blind Result
 * misses it. Accounts with no open Blind Run get a continuation seed; an
 * existing open run is never seeded or replaced.
 */
function continuationSeedsForReset(db: SusaninDatabase, quizId: number): ContinuationSeed[] {
	const runs = db
		.select({ id: blindRuns.id, accountId: blindRuns.accountId, status: blindRuns.status })
		.from(blindRuns)
		.where(eq(blindRuns.quizId, quizId))
		.all();

	const completed: ContinuationSeed[] = [];
	const accountsWithOpenRun = new Set<number>();
	for (const run of runs) {
		if (run.status === 'completed') {
			completed.push({ accountId: run.accountId, completedRunId: run.id });
		} else if (run.status === 'incomplete') {
			accountsWithOpenRun.add(run.accountId);
		}
	}

	return completed.filter((seed) => !accountsWithOpenRun.has(seed.accountId));
}

function collectDistractorUpdates(
	question: StoredQuestion,
	answers: readonly AdminQuizQuestionAnswer[]
): OptionTextUpdate[] {
	if (question.slots.length === 0) {
		return distractorTextUpdates(question.wholeOptions, answers[0]!.distractors);
	}

	const updates: OptionTextUpdate[] = [];
	for (const slot of question.slots) {
		const submitted = answers.find((answer) => answer.slot === slot.position)!;
		updates.push(...distractorTextUpdates(slot.options, submitted.distractors));
	}
	return updates;
}

/** Deletes and rebuilds the Question's Slots and Options with fresh ids. */
function rebuildQuestionSets(
	tx: QuizWriter,
	quizCode: string,
	question: StoredQuestion,
	answers: readonly AdminQuizQuestionAnswer[]
): void {
	tx.delete(quizOptions).where(eq(quizOptions.questionId, question.id)).run();
	tx.delete(quizSlots).where(eq(quizSlots.questionId, question.id)).run();

	if (question.slots.length === 0) {
		const answer = answers[0]!;
		insertOptions(tx, {
			quizCode,
			questionNumber: question.number,
			questionId: question.id,
			slotId: null,
			setKey: 'choice',
			answer: answer.answer,
			distractors: answer.distractors
		});
		return;
	}

	for (const slot of question.slots) {
		const answer = answers.find((candidate) => candidate.slot === slot.position)!;
		const inserted = tx
			.insert(quizSlots)
			.values({
				questionId: question.id,
				position: slot.position,
				answer: answer.answer
			})
			.returning({ id: quizSlots.id })
			.get();
		if (!inserted) {
			throw new Error(`Could not rebuild Slot ${slot.position} of Question ${question.number}.`);
		}

		insertOptions(tx, {
			quizCode,
			questionNumber: question.number,
			questionId: question.id,
			slotId: inserted.id,
			setKey: `slot-${slot.position}`,
			answer: answer.answer,
			distractors: answer.distractors
		});
	}
}

function insertOptions(
	tx: QuizWriter,
	input: {
		quizCode: string;
		questionNumber: number;
		questionId: number;
		slotId: number | null;
		setKey: string;
		answer: string;
		distractors: string[];
	}
): void {
	const ordered = orderedOptions({
		quizCode: input.quizCode,
		questionNumber: input.questionNumber,
		setKey: input.setKey,
		optionSet: { answer: input.answer, distractors: input.distractors }
	});
	for (const [index, option] of ordered.entries()) {
		tx.insert(quizOptions)
			.values({
				questionId: input.questionId,
				slotId: input.slotId,
				position: index + 1,
				text: option.text,
				isCorrect: option.correct
			})
			.run();
	}
}
