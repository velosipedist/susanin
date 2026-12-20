import { createHash } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { SusaninDatabase } from '../db';
import {
	blindDontKnows,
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
	type QuizQuestion,
	type QuizShorthandQuestion,
	type QuizSlotContent,
	type QuizSlotsQuestion
} from './format';
import {
	loadDontKnowsByRun,
	loadStoredQuestions,
	type StoredOption,
	type StoredQuestion
} from '../quiz-runs';

/** Any write surface shared by a database and its transaction. */
export type QuizWriter = Pick<SusaninDatabase, 'delete' | 'insert' | 'select' | 'update'>;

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
	continuationRunsCreated: number;
	completedResultsMissingAnswers: number;
	feedbackRunsPruned: number;
	feedbackRunsRemoved: number;
};

export type QuizPersistReport = QuizPersistCounts & {
	code: string;
	name: string;
	questions: number;
};

export type OptionTextUpdate = { optionId: number; text: string };

type AddedQuestionChange = { action: 'added'; question: QuizQuestion };

type KeptQuestionChange = {
	action: 'kept';
	question: QuizQuestion;
	questionId: number;
	textChanged: boolean;
	edited: boolean;
	optionTextUpdates: OptionTextUpdate[];
};

type ResetQuestionChange = { action: 'reset'; question: QuizQuestion; questionId: number };

/** One file Question and what persist will do with its stored counterpart. */
export type QuizQuestionChange =
	| AddedQuestionChange
	| KeptQuestionChange
	| ResetQuestionChange;

/** One completed result that persist will repair with a seeded open continuation. */
export type ContinuationSeed = { accountId: number; completedRunId: number };

/** The single content diff shared by the prod preview, the write and the report. */
export type QuizPersistPlan = {
	counts: QuizPersistCounts;
	changes: QuizQuestionChange[];
	removedQuestionIds: number[];
	resetQuestionIds: number[];
	feedbackRunIdsToRemove: number[];
	continuationSeeds: ContinuationSeed[];
};

/** Whether an installed Quiz carries the Admin-touched flag; a missing Quiz is unflagged. */
export function isQuizAdminTouched(db: SusaninDatabase, code: string): boolean {
	const stored = db
		.select({ adminTouched: quizzes.adminTouched })
		.from(quizzes)
		.where(eq(quizzes.code, code))
		.get();
	return stored?.adminTouched ?? false;
}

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
				continuationRunsCreated: 0,
				completedResultsMissingAnswers: 0,
				feedbackRunsPruned: 0,
				feedbackRunsRemoved: 0
			},
			changes: quiz.questions.map((question) => ({ action: 'added', question })),
			removedQuestionIds: [],
			resetQuestionIds: [],
			feedbackRunIdsToRemove: [],
			continuationSeeds: []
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
	const continuationImpact = readContinuationImpact(db, storedQuiz.id, changes);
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
			continuationRunsCreated: continuationImpact.seeds.length,
			completedResultsMissingAnswers: continuationImpact.completedResultsMissingAnswers,
			feedbackRunsPruned: feedbackImpact.pruned,
			feedbackRunsRemoved: feedbackImpact.removed
		},
		changes,
		removedQuestionIds,
		resetQuestionIds,
		feedbackRunIdsToRemove: feedbackImpact.runIdsToRemove,
		continuationSeeds: continuationImpact.seeds
	};
}

/** The file's option sets for a slotted Question; shorthand is one Slot at position 1. */
function slotSets(question: QuizShorthandQuestion | QuizSlotsQuestion): QuizSlotContent[] {
	if (question.kind === 'shorthand') {
		return [{ position: 1, answer: question.answer, distractors: question.distractors }];
	}
	return question.slots;
}

/** The single correct Option of a well-formed four-Option set, or null. */
export function correctOption(options: readonly StoredOption[]): StoredOption | null {
	if (options.length !== OPTIONS_PER_SET) return null;
	const correct = options.filter((option) => option.isCorrect);
	return correct.length === 1 ? correct[0] : null;
}

/** The keep plan for one Question, or null when its answer shape changed or is malformed. */
function keptQuestionChange(
	question: QuizQuestion,
	stored: StoredQuestion
): KeptQuestionChange | null {
	if (question.kind === 'choice') {
		if (stored.slots.length > 0) return null;

		const correct = correctOption(stored.wholeOptions);
		if (!correct || correct.text !== question.choice.answer) return null;

		return buildKeptChange(
			question,
			stored,
			distractorTextUpdates(stored.wholeOptions, question.choice.distractors)
		);
	}

	const sets = slotSets(question);
	if (stored.wholeOptions.length > 0 || stored.slots.length !== sets.length) return null;

	const optionTextUpdates: OptionTextUpdate[] = [];
	for (const set of sets) {
		const storedSlot = stored.slots.find((slot) => slot.position === set.position);
		if (!storedSlot) return null;

		const correct = correctOption(storedSlot.options);
		if (!correct || correct.text !== storedSlot.answer) return null;
		if (storedSlot.answer !== set.answer) return null;

		optionTextUpdates.push(...distractorTextUpdates(storedSlot.options, set.distractors));
	}

	return buildKeptChange(question, stored, optionTextUpdates);
}

/** A kept Question's edit flags and the Option texts persist rewrites in place. */
function buildKeptChange(
	question: QuizQuestion,
	stored: StoredQuestion,
	optionTextUpdates: OptionTextUpdate[]
): KeptQuestionChange {
	const textChanged = stored.text !== question.text;
	return {
		action: 'kept',
		question,
		questionId: stored.id,
		textChanged,
		edited: textChanged || optionTextUpdates.length > 0,
		optionTextUpdates
	};
}

/**
 * Matches the stored Distractors to the new texts where possible and rewrites
 * only the unmatched rows, so every retained Option keeps its id and position.
 */
export function distractorTextUpdates(
	storedOptions: readonly StoredOption[],
	newTexts: readonly string[]
): OptionTextUpdate[] {
	const remaining = storedOptions.filter((option) => !option.isCorrect);
	const missing: string[] = [];

	for (const text of newTexts) {
		const index = remaining.findIndex((option) => option.text === text);
		if (index === -1) missing.push(text);
		else remaining.splice(index, 1);
	}

	const updates: OptionTextUpdate[] = [];
	for (const [index, option] of remaining.entries()) {
		const text = missing[index];
		if (text !== undefined && text !== option.text) {
			updates.push({ optionId: option.id, text });
		}
	}
	return updates;
}

type ReplyImpact = Pick<QuizPersistCounts, 'repliesKept' | 'repliesReset' | 'learnersLosingReply'>;

/** Tallies kept and reset replies, including Don't know markers, and affected learners. */
function readReplyImpact(
	db: SusaninDatabase,
	quizId: number,
	lostQuestionIds: ReadonlySet<number>
): ReplyImpact {
	const blind = db
		.select({ questionId: blindReplyChoices.questionId, accountId: blindRuns.accountId })
		.from(blindReplyChoices)
		.innerJoin(blindRuns, eq(blindRuns.id, blindReplyChoices.runId))
		.where(eq(blindRuns.quizId, quizId))
		.all();
	const blindMarkers = db
		.select({ questionId: blindDontKnows.questionId, accountId: blindRuns.accountId })
		.from(blindDontKnows)
		.innerJoin(blindRuns, eq(blindRuns.id, blindDontKnows.runId))
		.where(eq(blindRuns.quizId, quizId))
		.all();
	const feedback = db
		.select({ questionId: feedbackReplyChoices.questionId, accountId: feedbackRuns.accountId })
		.from(feedbackReplyChoices)
		.innerJoin(feedbackRuns, eq(feedbackRuns.id, feedbackReplyChoices.runId))
		.where(eq(feedbackRuns.quizId, quizId))
		.all();

	let repliesKept = 0;
	let repliesReset = 0;
	const learnersLosingReply = new Set<number>();

	for (const reply of [...blind, ...blindMarkers, ...feedback]) {
		if (!lostQuestionIds.has(reply.questionId)) {
			repliesKept += 1;
			continue;
		}
		repliesReset += 1;
		learnersLosingReply.add(reply.accountId);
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
	const snapshot = db
		.select({
			runId: feedbackRunQuestions.runId,
			questionId: feedbackRunQuestions.questionId
		})
		.from(feedbackRunQuestions)
		.innerJoin(feedbackRuns, eq(feedbackRuns.id, feedbackRunQuestions.runId))
		.where(eq(feedbackRuns.quizId, quizId))
		.all();

	const questionsByRun = new Map<number, number[]>();
	for (const row of snapshot) {
		const questions = questionsByRun.get(row.runId);
		if (questions) questions.push(row.questionId);
		else questionsByRun.set(row.runId, [row.questionId]);
	}

	let pruned = 0;
	const runIdsToRemove: number[] = [];
	for (const [runId, questions] of questionsByRun) {
		const lost = questions.filter((questionId) => lostQuestionIds.has(questionId)).length;
		if (lost === 0) continue;
		if (lost === questions.length) runIdsToRemove.push(runId);
		else pruned += 1;
	}

	return { pruned, removed: runIdsToRemove.length, runIdsToRemove };
}

type ContinuationImpact = {
	seeds: ContinuationSeed[];
	completedResultsMissingAnswers: number;
};

/**
 * Finds completed results that no longer cover every current Question. Each
 * affected Account with no open Blind Run gets a continuation seed; an existing
 * open run, even an empty Start-over run, is never seeded or replaced.
 */
function readContinuationImpact(
	db: SusaninDatabase,
	quizId: number,
	changes: readonly QuizQuestionChange[]
): ContinuationImpact {
	const runs = db
		.select({ id: blindRuns.id, accountId: blindRuns.accountId, status: blindRuns.status })
		.from(blindRuns)
		.where(eq(blindRuns.quizId, quizId))
		.all();

	const completedRunByAccount = new Map<number, number>();
	const accountsWithOpenRun = new Set<number>();
	for (const run of runs) {
		if (run.status === 'completed') completedRunByAccount.set(run.accountId, run.id);
		else if (run.status === 'incomplete') accountsWithOpenRun.add(run.accountId);
	}
	if (completedRunByAccount.size === 0) return { seeds: [], completedResultsMissingAnswers: 0 };

	const coverage = currentQuestionCoverage(changes);
	const completedRunIds = [...completedRunByAccount.values()];
	const replyCounts = completedReplyCounts(db, completedRunIds);
	const markers = loadDontKnowsByRun(db, completedRunIds);

	const seeds: ContinuationSeed[] = [];
	let completedResultsMissingAnswers = 0;

	for (const [accountId, completedRunId] of completedRunByAccount) {
		if (
			completedResultCoversQuestions(
				coverage,
				replyCounts.get(completedRunId),
				markers.get(completedRunId)
			)
		) {
			continue;
		}

		completedResultsMissingAnswers += 1;
		if (!accountsWithOpenRun.has(accountId)) {
			seeds.push({ accountId, completedRunId });
		}
	}

	return { seeds, completedResultsMissingAnswers };
}

type ExpectedQuestionReplies = { questionId: number; expectedReplies: number };

type CurrentQuestionCoverage = {
	/** An added or reset Question has no replies in any completed result. */
	hasAddedOrResetQuestion: boolean;
	questions: ExpectedQuestionReplies[];
};

/** The current Questions a completed result must cover, or an unconditional miss. */
function currentQuestionCoverage(changes: readonly QuizQuestionChange[]): CurrentQuestionCoverage {
	const questions: ExpectedQuestionReplies[] = [];
	let hasAddedOrResetQuestion = false;

	for (const change of changes) {
		if (change.action === 'added' || change.action === 'reset') {
			hasAddedOrResetQuestion = true;
			continue;
		}
		questions.push({
			questionId: change.questionId,
			expectedReplies: expectedReplyCount(change.question)
		});
	}

	return { hasAddedOrResetQuestion, questions };
}

/** Whether a completed result holds a full reply or marker for every current Question. */
function completedResultCoversQuestions(
	coverage: CurrentQuestionCoverage,
	replyCounts: ReadonlyMap<number, number> | undefined,
	markers: ReadonlySet<number> | undefined
): boolean {
	if (coverage.hasAddedOrResetQuestion) return false;
	return coverage.questions.every(
		(question) =>
			(markers?.has(question.questionId) ?? false) ||
			(replyCounts?.get(question.questionId) ?? 0) >= question.expectedReplies
	);
}

/** One whole answer for a Slot-less Question, or one reply per Slot. */
function expectedReplyCount(question: QuizQuestion): number {
	return question.kind === 'choice' ? 1 : slotSets(question).length;
}

/** How many surviving replies each completed run holds per Question. */
function completedReplyCounts(
	db: SusaninDatabase,
	completedRunIds: readonly number[]
): Map<number, Map<number, number>> {
	const rows = db
		.select({ runId: blindReplyChoices.runId, questionId: blindReplyChoices.questionId })
		.from(blindReplyChoices)
		.where(inArray(blindReplyChoices.runId, [...completedRunIds]))
		.all();

	const countsByRun = new Map<number, Map<number, number>>();
	for (const row of rows) {
		let counts = countsByRun.get(row.runId);
		if (!counts) {
			counts = new Map();
			countsByRun.set(row.runId, counts);
		}
		counts.set(row.questionId, (counts.get(row.questionId) ?? 0) + 1);
	}
	return countsByRun;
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
		`  Continuation open runs created: ${counts.continuationRunsCreated}`,
		`  Completed results left with missing answers: ${counts.completedResultsMissingAnswers}`,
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
		`Continuation open runs created: ${report.continuationRunsCreated}. ` +
			`Completed results left with missing answers: ${report.completedResultsMissingAnswers}.`,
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
 * their snapshot loses Questions. A completed result that no longer covers every
 * current Question gets a continuation open run with its surviving replies and
 * Don't know markers when the Account has no open run; the completed result
 * itself stays until the continuation's first reply. The Quiz's `admin_touched`
 * flag clears in the same transaction as the content write. Other Quizzes,
 * Accounts, Group memberships and Tour content are never touched.
 */
export function persistQuiz(input: {
	db: SusaninDatabase;
	quiz: QuizFile;
	plan?: QuizPersistPlan;
}): QuizPersistReport {
	const issues = quizPlayabilityIssues(input.quiz);
	if (issues.length > 0) throw new QuizNotPlayableError(issues);

	const plan = input.plan ?? quizPersistPlan(input.db, input.quiz);
	const startedAt = Date.now();

	input.db.transaction((tx) => {
		const quizId = upsertQuiz(tx, input.quiz);

		if (plan.removedQuestionIds.length > 0) {
			tx.delete(quizQuestions)
				.where(inArray(quizQuestions.id, plan.removedQuestionIds))
				.run();
		}

		for (const change of plan.changes) {
			switch (change.action) {
				case 'added':
					insertQuestion(tx, input.quiz.code, quizId, change.question);
					break;
				case 'kept':
					updateKeptQuestion(tx, change);
					break;
				case 'reset':
					resetQuestion(tx, input.quiz.code, change);
					break;
			}
		}

		deleteResetQuestionProgress(tx, plan.resetQuestionIds, plan.feedbackRunIdsToRemove);
		seedContinuations(tx, quizId, plan.continuationSeeds, startedAt);
	});

	return {
		...plan.counts,
		code: input.quiz.code,
		name: input.quiz.name,
		questions: input.quiz.questions.length
	};
}

/**
 * Clears Don't know markers and Feedback snapshot rows for Questions that
 * reset, and deletes Feedback Runs whose snapshot becomes empty. Reply choices
 * cascade from the Option rows the reset replaces.
 */
export function deleteResetQuestionProgress(
	tx: QuizWriter,
	questionIds: readonly number[],
	feedbackRunIdsToRemove: readonly number[]
): void {
	if (questionIds.length > 0) {
		tx.delete(blindDontKnows)
			.where(inArray(blindDontKnows.questionId, [...questionIds]))
			.run();
		tx.delete(feedbackRunQuestions)
			.where(inArray(feedbackRunQuestions.questionId, [...questionIds]))
			.run();
	}
	if (feedbackRunIdsToRemove.length > 0) {
		tx.delete(feedbackRuns)
			.where(inArray(feedbackRuns.id, [...feedbackRunIdsToRemove]))
			.run();
	}
}

/**
 * Inserts each continuation open run directly and copies the completed result's
 * surviving replies and Don't know markers. It never goes through the reply API,
 * so the old completed result stays until the learner confirms the continuation's
 * first reply.
 */
export function seedContinuations(
	tx: QuizWriter,
	quizId: number,
	seeds: readonly ContinuationSeed[],
	startedAt: number
): void {
	for (const seed of seeds) {
		const continuation = tx
			.insert(blindRuns)
			.values({
				quizId,
				accountId: seed.accountId,
				status: 'incomplete',
				startedAt
			})
			.returning({ id: blindRuns.id })
			.get();
		if (!continuation) {
			throw new Error(`Could not seed a continuation Blind Run for account ${seed.accountId}.`);
		}

		const replies = tx
			.select({
				questionId: blindReplyChoices.questionId,
				slotId: blindReplyChoices.slotId,
				optionId: blindReplyChoices.optionId
			})
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, seed.completedRunId))
			.all();

		for (const reply of replies) {
			tx.insert(blindReplyChoices)
				.values({ runId: continuation.id, ...reply })
				.run();
		}

		const markers = tx
			.select({ questionId: blindDontKnows.questionId })
			.from(blindDontKnows)
			.where(eq(blindDontKnows.runId, seed.completedRunId))
			.all();

		for (const marker of markers) {
			tx.insert(blindDontKnows)
				.values({ runId: continuation.id, questionId: marker.questionId })
				.run();
		}
	}
}

function upsertQuiz(tx: QuizWriter, quiz: QuizFile): number {
	const existing = tx.select({ id: quizzes.id }).from(quizzes).where(eq(quizzes.code, quiz.code)).get();
	if (existing) {
		tx.update(quizzes)
			.set({ name: quiz.name, adminTouched: false })
			.where(eq(quizzes.id, existing.id))
			.run();
		return existing.id;
	}

	const inserted = tx
		.insert(quizzes)
		.values({ code: quiz.code, name: quiz.name, adminTouched: false })
		.returning({ id: quizzes.id })
		.get();
	if (!inserted) throw new Error(`Could not insert Quiz ${quiz.code}.`);
	return inserted.id;
}

/** Updates a kept Question's text and Distractor texts without touching any ids. */
function updateKeptQuestion(tx: QuizWriter, change: KeptQuestionChange): void {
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
}

/** Deletes one Question's Slots and Options, cascading its replies. */
export function deleteQuestionSets(tx: QuizWriter, questionId: number): void {
	tx.delete(quizOptions).where(eq(quizOptions.questionId, questionId)).run();
	tx.delete(quizSlots).where(eq(quizSlots.questionId, questionId)).run();
}

/** Replaces a reset Question's Slots and Options, cascading its replies. */
function resetQuestion(tx: QuizWriter, quizCode: string, change: ResetQuestionChange): void {
	deleteQuestionSets(tx, change.questionId);
	tx.update(quizQuestions)
		.set({ text: change.question.text })
		.where(eq(quizQuestions.id, change.questionId))
		.run();
	insertQuestionSets(tx, quizCode, change.questionId, change.question);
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

	for (const set of slotSets(question)) {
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

/** Writes one Slot's or whole-answer Option set with deterministic positions. */
export function insertOptions(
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
