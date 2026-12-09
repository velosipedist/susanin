import { createHash } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { SusaninDatabase } from '../db';
import {
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes
} from '../db/schema';
import {
	DISTRACTORS_PER_SET,
	OPTIONS_PER_SET,
	quizPlayabilityIssues,
	type QuizFile,
	type QuizOptionSet,
	type QuizPlayabilityIssue,
	type QuizQuestion
} from './format';
import { loadStoredQuestions, type StoredQuestion } from '../quiz-runs';

/** Any write surface shared by a database and its transaction. */
type QuizWriter = Pick<SusaninDatabase, 'delete' | 'insert' | 'select' | 'update'>;

/** The content and learner-progress impact of one persist. */
export type QuizPersistCounts = {
	questionsAdded: number;
	questionsKept: number;
	questionsEdited: number;
	questionsReset: number;
	questionsRemoved: number;
	repliesKept: number;
	repliesReset: number;
	learnersLosingReply: number;
	feedbackRunsPruned: number;
	feedbackRunsRemoved: number;
};

export type QuizPersistReport = QuizPersistCounts & {
	code: string;
	name: string;
	questions: number;
};

type OptionTextUpdate = { optionId: number; text: string };

/** One file Question and what persist will do with its stored counterpart. */
export type QuizQuestionChange =
	| { action: 'added'; question: QuizQuestion }
	| {
			action: 'kept';
			question: QuizQuestion;
			questionId: number;
			textChanged: boolean;
			edited: boolean;
			optionTextUpdates: OptionTextUpdate[];
	  }
	| { action: 'reset'; question: QuizQuestion; questionId: number };

/** The single content diff shared by the prod preview, the write and the report. */
export type QuizPersistPlan = {
	counts: QuizPersistCounts;
	changes: QuizQuestionChange[];
	removedQuestionIds: number[];
	resetQuestionIds: number[];
	feedbackRunIdsToRemove: number[];
};

/**
 * Reads the stored Quiz and classifies every file Question by stable `number`.
 * A Question is kept when its shape and correct answers are unchanged; its text
 * and Distractor texts may still be edited in place. Anything else resets that
 * Question alone. No row is written here.
 */
export function quizPersistPlan(db: SusaninDatabase, quiz: QuizFile): QuizPersistPlan {
	const storedQuiz = db
		.select({ id: quizzes.id })
		.from(quizzes)
		.where(eq(quizzes.code, quiz.code))
		.get();

	if (!storedQuiz) {
		return {
			counts: {
				questionsAdded: quiz.questions.length,
				questionsKept: 0,
				questionsEdited: 0,
				questionsReset: 0,
				questionsRemoved: 0,
				repliesKept: 0,
				repliesReset: 0,
				learnersLosingReply: 0,
				feedbackRunsPruned: 0,
				feedbackRunsRemoved: 0
			},
			changes: quiz.questions.map((question) => ({ action: 'added', question })),
			removedQuestionIds: [],
			resetQuestionIds: [],
			feedbackRunIdsToRemove: []
		};
	}

	const storedQuestions = loadStoredQuestions(db, storedQuiz.id);
	const storedByNumber = new Map(storedQuestions.map((question) => [question.number, question]));
	const fileNumbers = new Set(quiz.questions.map((question) => question.number));
	const removed = storedQuestions.filter((question) => !fileNumbers.has(question.number));

	const changes = quiz.questions.map((question): QuizQuestionChange => {
		const stored = storedByNumber.get(question.number);
		if (!stored) return { action: 'added', question };
		return keptQuestionChange(question, stored) ?? { action: 'reset', question, questionId: stored.id };
	});

	const resetQuestionIds = changes.flatMap((change) =>
		change.action === 'reset' ? [change.questionId] : []
	);
	const removedQuestionIds = removed.map((question) => question.id);
	const lostQuestionIds = new Set([...resetQuestionIds, ...removedQuestionIds]);

	const replyImpact = readReplyImpact(db, storedQuiz.id, lostQuestionIds);
	const feedbackImpact = readFeedbackImpact(db, storedQuiz.id, lostQuestionIds);
	const kept = changes.filter((change) => change.action === 'kept');

	return {
		counts: {
			questionsAdded: changes.filter((change) => change.action === 'added').length,
			questionsKept: kept.length,
			questionsEdited: kept.filter((change) => change.edited).length,
			questionsReset: resetQuestionIds.length,
			questionsRemoved: removed.length,
			...replyImpact,
			feedbackRunsPruned: feedbackImpact.pruned,
			feedbackRunsRemoved: feedbackImpact.removed
		},
		changes,
		removedQuestionIds,
		resetQuestionIds,
		feedbackRunIdsToRemove: feedbackImpact.runIdsToRemove
	};
}

/** The keep plan for one Question, or null when its answer shape changed or is malformed. */
function keptQuestionChange(
	question: QuizQuestion,
	stored: StoredQuestion
): QuizQuestionChange | null {
	if (question.kind === 'choice') {
		if (stored.slots.length > 0 || stored.wholeOptions.length !== OPTIONS_PER_SET) {
			return null;
		}
		const correct = stored.wholeOptions.filter((option) => option.isCorrect);
		if (correct.length !== 1 || correct[0].text !== question.choice.answer) return null;

		const optionTextUpdates = distractorTextUpdates(
			stored.wholeOptions,
			question.choice.distractors
		);
		return {
			action: 'kept',
			question,
			questionId: stored.id,
			textChanged: stored.text !== question.text,
			edited: stored.text !== question.text || optionTextUpdates.length > 0,
			optionTextUpdates
		};
	}

	const sets =
		question.kind === 'shorthand'
			? [{ position: 1, answer: question.answer, distractors: question.distractors }]
			: question.slots;

	if (stored.wholeOptions.length > 0 || stored.slots.length !== sets.length) return null;

	const optionTextUpdates: OptionTextUpdate[] = [];
	let edited = stored.text !== question.text;

	for (const set of sets) {
		const storedSlot = stored.slots.find((slot) => slot.position === set.position);
		if (!storedSlot || storedSlot.options.length !== OPTIONS_PER_SET) return null;

		const correct = storedSlot.options.filter((option) => option.isCorrect);
		if (correct.length !== 1 || correct[0].text !== storedSlot.answer) return null;
		if (storedSlot.answer !== set.answer) return null;

		const updates = distractorTextUpdates(storedSlot.options, set.distractors);
		if (updates.length > 0) edited = true;
		optionTextUpdates.push(...updates);
	}

	return {
		action: 'kept',
		question,
		questionId: stored.id,
		textChanged: stored.text !== question.text,
		edited,
		optionTextUpdates
	};
}

/**
 * Matches the stored Distractors to the new texts where possible and rewrites
 * only the unmatched rows, so every retained Option keeps its id and position.
 */
function distractorTextUpdates(
	storedOptions: readonly { id: number; text: string; isCorrect: boolean }[],
	newTexts: readonly string[]
): OptionTextUpdate[] {
	const remaining = storedOptions
		.filter((option) => !option.isCorrect)
		.map((option) => ({ id: option.id, text: option.text }));
	const missing: string[] = [];

	for (const text of newTexts) {
		const index = remaining.findIndex((option) => option.text === text);
		if (index === -1) missing.push(text);
		else remaining.splice(index, 1);
	}

	const storedText = new Map(storedOptions.map((option) => [option.id, option.text]));
	return remaining
		.map((option, index) => ({ optionId: option.id, text: missing[index] ?? option.text }))
		.filter((update) => update.text !== storedText.get(update.optionId));
}

type ReplyImpact = Pick<QuizPersistCounts, 'repliesKept' | 'repliesReset' | 'learnersLosingReply'>;

/** Counts replies on kept Questions and the learners whose replies are reset. */
function readReplyImpact(
	db: SusaninDatabase,
	quizId: number,
	lostQuestionIds: ReadonlySet<number>
): ReplyImpact {
	const blind = db
		.select({ id: blindRuns.id, accountId: blindRuns.accountId })
		.from(blindRuns)
		.where(eq(blindRuns.quizId, quizId))
		.all();
	const feedback = db
		.select({ id: feedbackRuns.id, accountId: feedbackRuns.accountId })
		.from(feedbackRuns)
		.where(eq(feedbackRuns.quizId, quizId))
		.all();
	const blindAccounts = new Map(blind.map((run) => [run.id, run.accountId]));
	const feedbackAccounts = new Map(feedback.map((run) => [run.id, run.accountId]));
	const blindIds = blind.map((run) => run.id);
	const feedbackIds = feedback.map((run) => run.id);

	const blindReplies =
		blindIds.length === 0
			? []
			: db
					.select({ runId: blindReplyChoices.runId, questionId: blindReplyChoices.questionId })
					.from(blindReplyChoices)
					.where(inArray(blindReplyChoices.runId, blindIds))
					.all();
	const feedbackReplies =
		feedbackIds.length === 0
			? []
			: db
					.select({
						runId: feedbackReplyChoices.runId,
						questionId: feedbackReplyChoices.questionId
					})
					.from(feedbackReplyChoices)
					.where(inArray(feedbackReplyChoices.runId, feedbackIds))
					.all();

	let repliesKept = 0;
	let repliesReset = 0;
	const learnersLosingReply = new Set<number>();

	for (const reply of blindReplies) {
		if (!lostQuestionIds.has(reply.questionId)) {
			repliesKept += 1;
			continue;
		}
		repliesReset += 1;
		const accountId = blindAccounts.get(reply.runId);
		if (accountId !== undefined) learnersLosingReply.add(accountId);
	}
	for (const reply of feedbackReplies) {
		if (!lostQuestionIds.has(reply.questionId)) {
			repliesKept += 1;
			continue;
		}
		repliesReset += 1;
		const accountId = feedbackAccounts.get(reply.runId);
		if (accountId !== undefined) learnersLosingReply.add(accountId);
	}

	return {
		repliesKept,
		repliesReset,
		learnersLosingReply: learnersLosingReply.size
	};
}

type FeedbackImpact = {
	pruned: number;
	removed: number;
	runIdsToRemove: number[];
};

/** Counts Feedback Runs losing snapshot Questions and those that become empty. */
function readFeedbackImpact(
	db: SusaninDatabase,
	quizId: number,
	lostQuestionIds: ReadonlySet<number>
): FeedbackImpact {
	const runs = db
		.select({ id: feedbackRuns.id })
		.from(feedbackRuns)
		.where(eq(feedbackRuns.quizId, quizId))
		.all();
	if (runs.length === 0) return { pruned: 0, removed: 0, runIdsToRemove: [] };

	const runIds = runs.map((run) => run.id);
	const snapshot = db
		.select({
			runId: feedbackRunQuestions.runId,
			questionId: feedbackRunQuestions.questionId
		})
		.from(feedbackRunQuestions)
		.where(inArray(feedbackRunQuestions.runId, runIds))
		.all();
	const byRun = new Map<number, number[]>();
	for (const row of snapshot) {
		const questions = byRun.get(row.runId);
		if (questions) questions.push(row.questionId);
		else byRun.set(row.runId, [row.questionId]);
	}

	let pruned = 0;
	let removed = 0;
	const runIdsToRemove: number[] = [];
	for (const run of runs) {
		const questions = byRun.get(run.id) ?? [];
		if (!questions.some((questionId) => lostQuestionIds.has(questionId))) continue;
		if (questions.some((questionId) => !lostQuestionIds.has(questionId))) pruned += 1;
		else {
			removed += 1;
			runIdsToRemove.push(run.id);
		}
	}

	return { pruned, removed, runIdsToRemove };
}

/** The destruction and preservation summary shown before the typed prod confirmation. */
export function formatQuizPersistSummary(quiz: QuizFile, plan: QuizPersistPlan): string {
	const counts = plan.counts;
	return [
		`quiz:persist will update the Quiz "${quiz.name}" (${quiz.code}):`,
		`  Questions added: ${counts.questionsAdded}`,
		`  Questions kept: ${counts.questionsKept} (${counts.questionsEdited} edited)`,
		`  Questions reset: ${counts.questionsReset}`,
		`  Questions removed: ${counts.questionsRemoved}`,
		`  Replies kept: ${counts.repliesKept}`,
		`  Replies reset: ${counts.repliesReset}`,
		`  Learners losing a reply: ${counts.learnersLosingReply}`,
		`  Feedback Runs pruned: ${counts.feedbackRunsPruned}`,
		`  Feedback Runs removed for an empty snapshot: ${counts.feedbackRunsRemoved}`,
		'  Accounts, Group memberships and Tour content are kept.'
	].join('\n');
}

/** Human-readable summary of one successful persist. */
export function formatQuizPersistReport(report: QuizPersistReport): string {
	return [
		`Persisted Quiz "${report.name}" (${report.code}): ${report.questions} question(s) ` +
			`(${report.questionsAdded} added, ${report.questionsKept} kept, ` +
			`${report.questionsEdited} edited, ${report.questionsReset} reset, ` +
			`${report.questionsRemoved} removed).`,
		`Kept ${report.repliesKept} reply(s); reset ${report.repliesReset} reply(s); ` +
			`${report.learnersLosingReply} learner(s) lost at least one reply.`,
		`Pruned ${report.feedbackRunsPruned} Feedback Run(s); ` +
			`removed ${report.feedbackRunsRemoved} for an empty snapshot.`,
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
 * Applies one persist plan in one transaction. The Quiz is upserted by `code`;
 * kept Questions update their text and Distractor texts in place; reset
 * Questions replace their Slots and Options, which cascades their replies;
 * added Questions have no replies; removed Questions are deleted. Blind Runs
 * and Feedback Runs survive, with Feedback Runs pruned or removed only when
 * their snapshot loses Questions. Other Quizzes, Accounts, Group memberships
 * and Tour content are never touched.
 */
export function persistQuiz(input: {
	db: SusaninDatabase;
	quiz: QuizFile;
	plan?: QuizPersistPlan;
}): QuizPersistReport {
	const issues = quizPlayabilityIssues(input.quiz);
	if (issues.length > 0) throw new QuizNotPlayableError(issues);

	const plan = input.plan ?? quizPersistPlan(input.db, input.quiz);

	input.db.transaction((tx) => {
		const quizId = upsertQuiz(tx, input.quiz);

		if (plan.removedQuestionIds.length > 0) {
			tx.delete(quizQuestions)
				.where(inArray(quizQuestions.id, plan.removedQuestionIds))
				.run();
		}

		for (const change of plan.changes) {
			if (change.action === 'added') {
				insertQuestion(tx, input.quiz.code, quizId, change.question);
				continue;
			}

			if (change.action === 'kept') {
				if (change.textChanged) {
					tx.update(quizQuestions)
						.set({ text: change.question.text })
						.where(eq(quizQuestions.id, change.questionId))
						.run();
				}
				for (const update of change.optionTextUpdates) {
					tx.update(quizOptions)
						.set({ text: update.text })
						.where(eq(quizOptions.id, update.optionId))
						.run();
				}
				continue;
			}

			tx.delete(quizOptions).where(eq(quizOptions.questionId, change.questionId)).run();
			tx.delete(quizSlots).where(eq(quizSlots.questionId, change.questionId)).run();
			tx.update(quizQuestions)
				.set({ text: change.question.text })
				.where(eq(quizQuestions.id, change.questionId))
				.run();
			insertQuestionSets(tx, input.quiz.code, change.questionId, change.question);
		}

		if (plan.resetQuestionIds.length > 0) {
			tx.delete(feedbackRunQuestions)
				.where(inArray(feedbackRunQuestions.questionId, plan.resetQuestionIds))
				.run();
		}
		if (plan.feedbackRunIdsToRemove.length > 0) {
			tx.delete(feedbackRuns)
				.where(inArray(feedbackRuns.id, plan.feedbackRunIdsToRemove))
				.run();
		}
	});

	return {
		...plan.counts,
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

/** Inserts one new Question's text, Slots and Options. */
function insertQuestion(
	tx: QuizWriter,
	quizCode: string,
	quizId: number,
	question: QuizQuestion
): void {
	const row = tx
		.insert(quizQuestions)
		.values({ quizId, number: question.number, text: question.text })
		.returning({ id: quizQuestions.id })
		.get();
	if (!row) throw new Error(`Could not insert Question ${question.number}.`);

	insertQuestionSets(tx, quizCode, row.id, question);
}

/** Writes a Question's Slots or whole-answer Options from the file. */
function insertQuestionSets(
	tx: QuizWriter,
	quizCode: string,
	questionId: number,
	question: QuizQuestion
): void {
	if (question.kind === 'choice') {
		insertOptions(tx, {
			quizCode,
			questionNumber: question.number,
			questionId,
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
			.values({ questionId, position: set.position, answer: set.answer })
			.returning({ id: quizSlots.id })
			.get();
		if (!slot) throw new Error(`Could not insert Slot ${set.position} of Question ${question.number}.`);

		insertOptions(tx, {
			quizCode,
			questionNumber: question.number,
			questionId,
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
 * Assigns the four Option positions deterministically so every fresh install of
 * the same content stores the same order and the correct Option is not pinned to
 * a fixed position. Hashing keeps the command LLM-free and reproducible.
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
