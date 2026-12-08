import { createHash } from 'node:crypto';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { SusaninDatabase } from '../db';
import {
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes
} from '../db/schema';
import {
	DISTRACTORS_PER_SET,
	quizPlayabilityIssues,
	type QuizFile,
	type QuizOptionSet,
	type QuizPlayabilityIssue,
	type QuizQuestion
} from './format';

/** Any write surface shared by a database and its transaction. */
type QuizWriter = Pick<SusaninDatabase, 'delete' | 'insert' | 'select' | 'update'>;

/** The stored Question and learner-progress rows a persist replaces. */
export type QuizPersistCounts = {
	questionsAdded: number;
	questionsUpdated: number;
	questionsDeleted: number;
	learners: number;
	blindRuns: number;
	feedbackRuns: number;
	replies: number;
};

export type QuizPersistReport = QuizPersistCounts & {
	code: string;
	name: string;
	questions: number;
};

/** Reads the exact rows a persist will replace, without writing anything. */
export function quizPersistCounts(db: SusaninDatabase, quiz: QuizFile): QuizPersistCounts {
	const stored = db.select({ id: quizzes.id }).from(quizzes).where(eq(quizzes.code, quiz.code)).get();
	if (!stored) {
		return {
			questionsAdded: quiz.questions.length,
			questionsUpdated: 0,
			questionsDeleted: 0,
			learners: 0,
			blindRuns: 0,
			feedbackRuns: 0,
			replies: 0
		};
	}

	const storedNumbers = db
		.select({ number: quizQuestions.number })
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, stored.id))
		.all()
		.map((row) => row.number);
	const fileNumbers = new Set(quiz.questions.map((question) => question.number));
	const retained = storedNumbers.filter((number) => fileNumbers.has(number)).length;

	const blind = db
		.select({ id: blindRuns.id, accountId: blindRuns.accountId })
		.from(blindRuns)
		.where(eq(blindRuns.quizId, stored.id))
		.all();
	const feedback = db
		.select({ id: feedbackRuns.id, accountId: feedbackRuns.accountId })
		.from(feedbackRuns)
		.where(eq(feedbackRuns.quizId, stored.id))
		.all();
	const blindIds = blind.map((run) => run.id);
	const feedbackIds = feedback.map((run) => run.id);

	const blindReplies =
		blindIds.length === 0
			? 0
			: (db
					.select({ count: sql<number>`count(*)` })
					.from(blindReplyChoices)
					.where(inArray(blindReplyChoices.runId, blindIds))
					.get()?.count ?? 0);
	const feedbackReplies =
		feedbackIds.length === 0
			? 0
			: (db
					.select({ count: sql<number>`count(*)` })
					.from(feedbackReplyChoices)
					.where(inArray(feedbackReplyChoices.runId, feedbackIds))
					.get()?.count ?? 0);

	return {
		questionsAdded: quiz.questions.length - retained,
		questionsUpdated: retained,
		questionsDeleted: storedNumbers.length - retained,
		learners: new Set([...blind, ...feedback].map((run) => run.accountId)).size,
		blindRuns: blind.length,
		feedbackRuns: feedback.length,
		replies: blindReplies + feedbackReplies
	};
}

/** The destruction summary shown before the typed prod confirmation. */
export function formatQuizPersistSummary(quiz: QuizFile, counts: QuizPersistCounts): string {
	return [
		`quiz:persist will replace the Quiz "${quiz.name}" (${quiz.code}) and reset its learner progress:`,
		`  Questions added: ${counts.questionsAdded}`,
		`  Questions updated: ${counts.questionsUpdated}`,
		`  Questions deleted: ${counts.questionsDeleted}`,
		`  Learners affected: ${counts.learners}`,
		`  Blind Runs to destroy: ${counts.blindRuns}`,
		`  Feedback Runs to destroy: ${counts.feedbackRuns}`,
		`  Replies to destroy: ${counts.replies}`,
		'  Accounts, Group memberships and Tour content are kept.'
	].join('\n');
}

/** Human-readable summary of one successful persist. */
export function formatQuizPersistReport(report: QuizPersistReport): string {
	return [
		`Persisted Quiz "${report.name}" (${report.code}): ${report.questions} question(s) ` +
			`(${report.questionsAdded} added, ${report.questionsUpdated} updated, ${report.questionsDeleted} deleted).`,
		`Reset ${report.learners} learner(s): deleted ${report.blindRuns} Blind Run(s), ` +
			`${report.feedbackRuns} Feedback Run(s) and ${report.replies} reply(s).`,
		'Other Quizzes, accounts, Group memberships and Tour content were kept.'
	].join('\n');
}

export class QuizNotPlayableError extends Error {
	constructor(readonly issues: QuizPlayabilityIssue[]) {
		super(
			issues
				.map((issue) => `  ${issue.path}: ${issue.message}`)
				.join('\n')
		);
		this.name = 'QuizNotPlayableError';
	}
}

/**
 * Replaces one Quiz's content in one transaction. The Quiz is upserted by
 * `code`; Questions are upserted by `number`, absent Questions are deleted
 * with their Slots, Options and replies, and every Blind Run, Feedback Run and
 * reply of this Quiz is destroyed for every learner. Other Quizzes, Accounts,
 * Group memberships and Tour content are never touched.
 */
export function persistQuiz(input: { db: SusaninDatabase; quiz: QuizFile }): QuizPersistReport {
	const issues = quizPlayabilityIssues(input.quiz);
	if (issues.length > 0) throw new QuizNotPlayableError(issues);

	const counts = quizPersistCounts(input.db, input.quiz);

	input.db.transaction((tx) => {
		const quizId = upsertQuiz(tx, input.quiz);

		tx.delete(feedbackRuns).where(eq(feedbackRuns.quizId, quizId)).run();
		tx.delete(blindRuns).where(eq(blindRuns.quizId, quizId)).run();

		const existingQuestionIds = tx
			.select({ id: quizQuestions.id })
			.from(quizQuestions)
			.where(eq(quizQuestions.quizId, quizId))
			.all()
			.map((row) => row.id);

		if (existingQuestionIds.length > 0) {
			tx.delete(quizOptions)
				.where(inArray(quizOptions.questionId, existingQuestionIds))
				.run();
			tx.delete(quizSlots)
				.where(inArray(quizSlots.questionId, existingQuestionIds))
				.run();
		}

		const fileNumbers = input.quiz.questions.map((question) => question.number);
		if (fileNumbers.length === 0) {
			tx.delete(quizQuestions).where(eq(quizQuestions.quizId, quizId)).run();
		} else {
			tx.delete(quizQuestions)
				.where(
					and(
						eq(quizQuestions.quizId, quizId),
						notInArray(quizQuestions.number, fileNumbers)
					)
				)
				.run();
		}

		for (const question of input.quiz.questions) {
			upsertQuestion(tx, input.quiz.code, quizId, question);
		}
	});

	return {
		...counts,
		code: input.quiz.code,
		name: input.quiz.name,
		questions: input.quiz.questions.length
	};
}

function upsertQuiz(tx: QuizWriter, quiz: QuizFile): number {
	const existing = tx.select({ id: quizzes.id }).from(quizzes).where(eq(quizzes.code, quiz.code)).get();
	if (existing) {
		tx.update(quizzes).set({ name: quiz.name }).where(eq(quizzes.id, existing.id)).run();
		return existing.id;
	}

	const inserted = tx
		.insert(quizzes)
		.values({ code: quiz.code, name: quiz.name })
		.returning({ id: quizzes.id })
		.get();
	if (!inserted) throw new Error(`Could not insert Quiz ${quiz.code}.`);
	return inserted.id;
}

/** Upserts one Question's text and writes its Slots or whole-answer Options. */
function upsertQuestion(
	tx: QuizWriter,
	quizCode: string,
	quizId: number,
	question: QuizQuestion
): void {
	const row = tx
		.insert(quizQuestions)
		.values({ quizId, number: question.number, text: question.text })
		.onConflictDoUpdate({
			target: [quizQuestions.quizId, quizQuestions.number],
			set: { text: question.text }
		})
		.returning({ id: quizQuestions.id })
		.get();
	if (!row) throw new Error(`Could not insert Question ${question.number}.`);

	if (question.kind === 'choice') {
		insertOptions(tx, {
			quizCode,
			questionNumber: question.number,
			questionId: row.id,
			slotId: null,
			setKey: 'choice',
			optionSet: question.choice
		});
		return;
	}

	const sets =
		question.kind === 'shorthand'
			? [{ position: 1, answer: question.answer, distractors: question.distractors }]
			: question.slots;

	for (const set of sets) {
		const slot = tx
			.insert(quizSlots)
			.values({ questionId: row.id, position: set.position, answer: set.answer })
			.returning({ id: quizSlots.id })
			.get();
		if (!slot) throw new Error(`Could not insert Slot ${set.position} of Question ${question.number}.`);

		insertOptions(tx, {
			quizCode,
			questionNumber: question.number,
			questionId: row.id,
			slotId: slot.id,
			setKey: `slot-${set.position}`,
			optionSet: set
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
		optionSet: QuizOptionSet;
	}
): void {
	const ordered = orderedOptions(input);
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

type OptionOrderInput = {
	quizCode: string;
	questionNumber: number;
	setKey: string;
	optionSet: QuizOptionSet;
};

/**
 * Assigns the four Option positions deterministically so every persist of the
 * same content stores the same order and the correct Option is not pinned to a
 * fixed position. Hashing keeps the command LLM-free and reproducible.
 */
export function orderedOptions(input: OptionOrderInput): { text: string; correct: boolean }[] {
	if (input.optionSet.distractors.length !== DISTRACTORS_PER_SET) {
		throw new Error('A playable option set needs exactly three Distractors.');
	}

	const options = [
		{ text: input.optionSet.answer, correct: true },
		...input.optionSet.distractors.map((text) => ({ text, correct: false }))
	];

	return options
		.map((option) => ({ ...option, hash: optionHash(input, option.text) }))
		.sort(
			(left, right) =>
				compareText(left.hash, right.hash) || compareText(left.text, right.text)
		)
		.map(({ text, correct }) => ({ text, correct }));
}

/** Hashes one Option's text with its Quiz, Question and set so positions are reproducible. */
function optionHash(input: OptionOrderInput, text: string): string {
	return createHash('sha256')
		.update([input.quizCode, input.questionNumber, input.setKey, text].join('\u0000'))
		.digest('hex');
}

/** Locale-independent string order so every machine stores the same Option positions. */
function compareText(left: string, right: string): number {
	if (left === right) return 0;
	return left < right ? -1 : 1;
}
