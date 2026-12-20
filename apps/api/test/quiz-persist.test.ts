import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { parse, stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { openDatabase, type SusaninDatabase } from '../src/db';
import {
	accounts,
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
} from '../src/db/schema';
import {
	devFile,
	prodEnv,
	prodFile,
	provisionGroups,
	runCli,
	runCliAsync,
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';

const CLI = fileURLToPath(new URL('../src/quiz/persist-cli.ts', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/quiz.yaml', import.meta.url));
const QUIZ_CODE = 'sample-general-history';

function runPersistTty(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCliAsync(CLI, cwd, args, { ...options, tty: true });
}

function markAdminTouched(file: string, code: string): void {
	const { db, close } = openDatabase(file);
	try {
		db.update(quizzes).set({ adminTouched: true }).where(eq(quizzes.code, code)).run();
	} finally {
		close();
	}
}

type RawQuiz = Record<string, unknown> & { questions: Record<string, unknown>[] };

function tempDir(): string {
	return makeTempDir('susanin-quiz-persist-');
}

function runPersist(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCli(CLI, cwd, args, options);
}

function readFixture(): RawQuiz {
	return parse(readFileSync(FIXTURE, 'utf8')) as RawQuiz;
}

function writeQuiz(cwd: string, quiz: unknown, name = 'quiz.yaml'): string {
	const path = join(cwd, name);
	writeFileSync(path, stringify(quiz));
	return path;
}

function quizRow(db: SusaninDatabase, code: string) {
	return db.select().from(quizzes).where(eq(quizzes.code, code)).get();
}

function questionsOf(db: SusaninDatabase, quizId: number) {
	return db
		.select()
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quizId))
		.orderBy(quizQuestions.number)
		.all();
}

function questionAt(db: SusaninDatabase, quizId: number, number: number) {
	const question = questionsOf(db, quizId).find((candidate) => candidate.number === number);
	if (!question) throw new Error(`Missing Question ${number}`);
	return question;
}

function slotsOf(db: SusaninDatabase, questionId: number) {
	return db
		.select()
		.from(quizSlots)
		.where(eq(quizSlots.questionId, questionId))
		.orderBy(quizSlots.position)
		.all();
}

function optionRows(db: SusaninDatabase, questionId: number, slotId: number | null) {
	return db
		.select()
		.from(quizOptions)
		.where(eq(quizOptions.questionId, questionId))
		.orderBy(quizOptions.position)
		.all()
		.filter((option) => option.slotId === slotId);
}

function addAccount(db: SusaninDatabase, telegramId: number): number {
	const account = db
		.insert(accounts)
		.values({
			telegramId,
			displayName: `Quiz Learner ${telegramId}`,
			groupName: 'A',
			createdAt: 1
		})
		.returning({ id: accounts.id })
		.get();
	if (!account) throw new Error('Could not insert account');
	return account.id;
}

function addBlindRun(
	db: SusaninDatabase,
	input: { quizId: number; accountId: number; status: 'incomplete' | 'completed' }
): number {
	const run = db
		.insert(blindRuns)
		.values({
			quizId: input.quizId,
			accountId: input.accountId,
			status: input.status,
			startedAt: 10,
			completedAt: input.status === 'completed' ? 20 : null
		})
		.returning({ id: blindRuns.id })
		.get();
	if (!run) throw new Error('Could not insert blind run');
	return run.id;
}

function addFeedbackRun(
	db: SusaninDatabase,
	input: {
		quizId: number;
		accountId: number;
		blindRunId: number | null;
		questionIds: number[];
		status?: 'incomplete' | 'completed';
	}
): number {
	const run = db
		.insert(feedbackRuns)
		.values({
			quizId: input.quizId,
			accountId: input.accountId,
			blindRunId: input.blindRunId,
			status: input.status ?? 'incomplete',
			startedAt: 30,
			completedAt: input.status === 'completed' ? 40 : null
		})
		.returning({ id: feedbackRuns.id })
		.get();
	if (!run) throw new Error('Could not insert feedback run');

	for (const questionId of input.questionIds) {
		db.insert(feedbackRunQuestions).values({ runId: run.id, questionId }).run();
	}
	return run.id;
}

/** One Option id per Slot, or one whole-answer Option for a Slot-less Question. */
function choicesFor(
	db: SusaninDatabase,
	questionId: number,
	correct: boolean
): { slotId: number | null; optionId: number }[] {
	const slots = slotsOf(db, questionId);
	const sets =
		slots.length === 0
			? [{ slotId: null, options: optionRows(db, questionId, null) }]
			: slots.map((slot) => ({
					slotId: slot.id,
					options: optionRows(db, questionId, slot.id)
				}));

	return sets.map((set) => {
		const option = set.options.find((candidate) => candidate.isCorrect === correct);
		if (!option) throw new Error('Missing expected Option');
		return { slotId: set.slotId, optionId: option.id };
	});
}

function answerBlind(
	db: SusaninDatabase,
	runId: number,
	questionId: number,
	correct: boolean
): void {
	for (const choice of choicesFor(db, questionId, correct)) {
		db.insert(blindReplyChoices)
			.values({ runId, questionId, slotId: choice.slotId, optionId: choice.optionId })
			.run();
	}
}

function answerFeedback(
	db: SusaninDatabase,
	runId: number,
	questionId: number,
	correct: boolean
): void {
	for (const choice of choicesFor(db, questionId, correct)) {
		db.insert(feedbackReplyChoices)
			.values({ runId, questionId, slotId: choice.slotId, optionId: choice.optionId })
			.run();
	}
}

function markBlindDontKnow(db: SusaninDatabase, runId: number, questionId: number): void {
	db.insert(blindDontKnows).values({ runId, questionId }).run();
}

/**
 * Creates a completed Blind Run with one Don't know marker and every other
 * Question answered correctly.
 */
function seedCompletedRunWithDontKnow(
	db: SusaninDatabase,
	input: { quizId: number; telegramId: number; markedNumber: number }
) {
	const accountId = addAccount(db, input.telegramId);
	const completedId = addBlindRun(db, {
		quizId: input.quizId,
		accountId,
		status: 'completed'
	});
	const markedQuestion = questionAt(db, input.quizId, input.markedNumber);
	markBlindDontKnow(db, completedId, markedQuestion.id);
	for (const question of questionsOf(db, input.quizId)) {
		if (question.number !== input.markedNumber) {
			answerBlind(db, completedId, question.id, true);
		}
	}
	return { accountId, completedId, markedQuestion };
}

function blindDontKnowRows(db: SusaninDatabase, runId: number) {
	return db
		.select()
		.from(blindDontKnows)
		.where(eq(blindDontKnows.runId, runId))
		.orderBy(blindDontKnows.questionId)
		.all();
}

function blindReplyRows(db: SusaninDatabase, runId: number) {
	return db
		.select()
		.from(blindReplyChoices)
		.where(eq(blindReplyChoices.runId, runId))
		.orderBy(blindReplyChoices.id)
		.all();
}

function blindRunsFor(db: SusaninDatabase, quizId: number, accountId: number) {
	return db
		.select()
		.from(blindRuns)
		.where(and(eq(blindRuns.quizId, quizId), eq(blindRuns.accountId, accountId)))
		.orderBy(blindRuns.id)
		.all();
}

/** Reply identity independent of insertion order. */
function replyIdentity(rows: { questionId: number; slotId: number | null; optionId: number }[]) {
	return rows
		.map((row) => `${row.questionId}:${row.slotId ?? 'whole'}:${row.optionId}`)
		.sort();
}

function feedbackReplyRows(db: SusaninDatabase, runId: number) {
	return db
		.select()
		.from(feedbackReplyChoices)
		.where(eq(feedbackReplyChoices.runId, runId))
		.orderBy(feedbackReplyChoices.id)
		.all();
}

function snapshotNumbers(db: SusaninDatabase, runId: number): number[] {
	return db
		.select({ number: quizQuestions.number })
		.from(feedbackRunQuestions)
		.innerJoin(quizQuestions, eq(quizQuestions.id, feedbackRunQuestions.questionId))
		.where(eq(feedbackRunQuestions.runId, runId))
		.orderBy(quizQuestions.number)
		.all()
		.map((row) => row.number);
}

describe('quiz:persist at the CLI process boundary', () => {
	it('--help prints usage and exits zero', () => {
		const { status, stdout } = runPersist(tempDir(), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toContain('Usage: pnpm quiz:persist --dev|--prod --file <yaml>');
		expect(stdout).toContain('quiz:parse:distractors');
	});

	it('requires exactly one instance and an explicit Quiz file', () => {
		const cwd = tempDir();
		const file = writeQuiz(cwd, readFixture());

		const noInstance = runPersist(cwd, ['--file', file]);
		expect(noInstance.status).toBe(1);
		expect(noInstance.stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(noInstance.stderr).toContain('Usage: pnpm quiz:persist');

		const noFile = runPersist(cwd, ['--dev']);
		expect(noFile.status).toBe(1);
		expect(noFile.stderr).toMatch(/Quiz file path is required/);
		expect(noFile.stderr).toContain('Usage: pnpm quiz:persist');

		for (const args of [['--dev', '--dev'], ['--prod', '--prod'], ['--dev', '--prod']]) {
			const doubled = runPersist(cwd, args);
			expect(doubled.status).toBe(1);
			expect(doubled.stderr).toMatch(/exactly one of --dev or --prod/);
		}

		const unknown = runPersist(cwd, ['--dev', '--file', file, '--reset-progress']);
		expect(unknown.status).toBe(1);
		expect(unknown.stderr).toMatch(/Unknown argument: --reset-progress/);

		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('installs the Quiz with Slots, whole-answer Options and one correct Option per set', () => {
		const cwd = tempDir();
		provisionGroups(cwd);

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', FIXTURE], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).toContain(
			'Persisted Quiz "Sample General History" (sample-general-history): 4 question(s) (4 added, 0 kept, 0 edited, 0 reset, 0 removed).'
		);
		expect(stdout).not.toContain('Type "prod" to proceed');

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history');
		expect(quiz).toEqual(expect.objectContaining({ name: 'Sample General History' }));

		const questions = questionsOf(db, quiz!.id);
		expect(questions.map((question) => [question.number, question.text])).toEqual([
			[1, 'In what year was the invented Treaty of Sample Bay signed?'],
			[2, 'The invented Sample Harbour lies at {1} of Example Island and covers {2} square kilometres.'],
			[3, "Which of the following lists exactly the ways the invented Guide Service protects a sample group's bags?"],
			[4, 'How many invented Sample Points does a completed Imaginary Trail earn?']
		]);

		// Question 1 shorthand: one Slot and four Options.
		const q1 = questions[0];
		const q1Slots = slotsOf(db, q1.id);
		expect(q1Slots).toEqual([expect.objectContaining({ position: 1, answer: '1888' })]);
		expectOptionSet(db, q1.id, q1Slots[0].id, '1888');

		// Question 2 multi-Slot: two Slots in marker order.
		const q2 = questions[1];
		const q2Slots = slotsOf(db, q2.id);
		expect(q2Slots.map((slot) => [slot.position, slot.answer])).toEqual([
			[1, 'the south'],
			[2, '1,104']
		]);
		expectOptionSet(db, q2.id, q2Slots[0].id, 'the south');
		expectOptionSet(db, q2.id, q2Slots[1].id, '1,104');

		// Questions 3 and 4 are Slot-less: four whole-answer Options and no Slots.
		for (const [index, answer] of [
			[2, 'Count the bags at every stop, keep the group together, and remind guests to use the hotel safe.'],
			[3, '24']
		] as const) {
			const question = questions[index];
			expect(slotsOf(db, question.id)).toEqual([]);
			expectOptionSet(db, question.id, null, answer);
		}

		expect(db.select().from(blindRuns).where(eq(blindRuns.quizId, quiz!.id)).all()).toEqual([]);
		close();
	});

	it('assigns a stable Option order and does not pin the correct Option to one position', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const first = optionSnapshot(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);
		expect(optionSnapshot(cwd)).toEqual(first);

		const correctPositions = new Set(
			dbOptions(cwd)
				.filter((option) => option.isCorrect)
				.map((option) => option.position)
		);
		expect(correctPositions.size).toBeGreaterThan(1);
	});

	it('re-persisting the same file keeps Blind Runs, Feedback Runs, replies and Option ids', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8100);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const feedbackId = addFeedbackRun(db, {
			quizId: quiz.id,
			accountId,
			blindRunId: blindId,
			questionIds: [questionAt(db, quiz.id, 2).id, questionAt(db, quiz.id, 4).id]
		});
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 2).id, false);
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 4).id, true);
		const blindBefore = blindReplyRows(db, blindId);
		const feedbackBefore = feedbackReplyRows(db, feedbackId);
		close();

		const before = snapshotOf(devFile(cwd));
		const { status, stdout } = runPersist(cwd, ['--dev', '--file', FIXTURE]);
		expect(status).toBe(0);
		expect(stdout).toContain('(0 added, 4 kept, 0 edited, 0 reset, 0 removed).');
		expect(stdout).toContain('Kept 8 reply(s); reset 0 reply(s); 0 learner(s) lost at least one reply.');
		expect(snapshotOf(devFile(cwd))).toEqual(before);

		const after = openDatabase(devFile(cwd));
		try {
			expect(blindReplyRows(after.db, blindId)).toEqual(blindBefore);
			expect(feedbackReplyRows(after.db, feedbackId)).toEqual(feedbackBefore);
		} finally {
			after.close();
		}
	});

	it('keeps runs and replies through text and Distractor edits', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8101);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const feedbackId = addFeedbackRun(db, {
			quizId: quiz.id,
			accountId,
			blindRunId: blindId,
			questionIds: [questionAt(db, quiz.id, 2).id]
		});
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 2).id, false);
		const blindBefore = blindReplyRows(db, blindId);
		const feedbackBefore = feedbackReplyRows(db, feedbackId);
		const q1OptionsBefore = optionsForQuestion(db, questionAt(db, quiz.id, 1).id);
		const q2SlotsBefore = slotsOf(db, questionAt(db, quiz.id, 2).id);
		const q2OptionsBefore = q2SlotsBefore.flatMap((slot) =>
			optionRows(db, questionAt(db, quiz.id, 2).id, slot.id)
		);
		const q4OptionsBefore = optionsForQuestion(db, questionAt(db, quiz.id, 4).id);
		close();

		const changed = readFixture();
		const q1 = changed.questions.find((question) => question.number === 1)!;
		q1.text = 'In what year was the edited invented Treaty of Sample Bay signed?';
		q1.distractors = ['1849', '1869', '1909'];
		const q2 = changed.questions.find((question) => question.number === 2)!;
		q2.text = 'The edited invented Sample Harbour lies at {1} of Example Island and covers {2} square kilometres.';
		const q2Slots = q2.slots as { answer: string; distractors: string[] }[];
		q2Slots[0].distractors[0] = 'the far north';
		const q4 = changed.questions.find((question) => question.number === 4)!;
		q4.text = 'How many edited invented Sample Points does a completed Imaginary Trail earn?';
		(q4.choice as { distractors: string[] }).distractors[0] = '11';

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('(0 added, 4 kept, 3 edited, 0 reset, 0 removed).');
		expect(stdout).toContain('Kept 7 reply(s); reset 0 reply(s); 0 learner(s) lost at least one reply.');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			expect(questionAt(after.db, updated.id, 1).text).toBe(
				'In what year was the edited invented Treaty of Sample Bay signed?'
			);
			expect(questionAt(after.db, updated.id, 2).text).toContain('edited invented Sample Harbour');
			expect(blindReplyRows(after.db, blindId)).toEqual(blindBefore);
			expect(feedbackReplyRows(after.db, feedbackId)).toEqual(feedbackBefore);

			const q1OptionsAfter = optionsForQuestion(after.db, questionAt(after.db, updated.id, 1).id);
			expect(q1OptionsAfter.map((option) => option.id)).toEqual(
				q1OptionsBefore.map((option) => option.id)
			);
			expect(q1OptionsAfter.filter((option) => option.isCorrect).map((option) => option.text)).toEqual([
				'1888'
			]);
			expect(
				q1OptionsAfter
					.filter((option) => !option.isCorrect)
					.map((option) => option.text)
					.sort()
			).toEqual(['1849', '1869', '1909']);

			const q2Question = questionAt(after.db, updated.id, 2);
			expect(slotsOf(after.db, q2Question.id).map((slot) => slot.id)).toEqual(
				q2SlotsBefore.map((slot) => slot.id)
			);
			const q2OptionsAfter = slotsOf(after.db, q2Question.id).flatMap((slot) =>
				optionRows(after.db, q2Question.id, slot.id)
			);
			expect(q2OptionsAfter.map((option) => option.id)).toEqual(
				q2OptionsBefore.map((option) => option.id)
			);
			expect(
				optionRows(after.db, q2Question.id, slotsOf(after.db, q2Question.id)[0].id)
					.filter((option) => !option.isCorrect)
					.map((option) => option.text)
					.sort()
			).toEqual(['the east', 'the far north', 'the west']);

			const q4Question = questionAt(after.db, updated.id, 4);
			expect(q4Question.text).toContain('edited invented Sample Points');
			const q4OptionsAfter = optionsForQuestion(after.db, q4Question.id);
			expect(q4OptionsAfter.map((option) => option.id)).toEqual(
				q4OptionsBefore.map((option) => option.id)
			);
			expect(
				q4OptionsAfter
					.filter((option) => !option.isCorrect)
					.map((option) => option.text)
					.sort()
			).toEqual(['11', '18', '36']);
		} finally {
			after.close();
		}
	});

	it('resets only the Question whose correct answer changed', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8102);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const feedbackId = addFeedbackRun(db, {
			quizId: quiz.id,
			accountId,
			blindRunId: blindId,
			questionIds: questionsOf(db, quiz.id).map((question) => question.id)
		});
		for (const question of questionsOf(db, quiz.id)) {
			answerFeedback(db, feedbackId, question.id, true);
		}
		const q2Before = questionAt(db, quiz.id, 2);
		const q2SlotIdsBefore = slotsOf(db, q2Before.id).map((slot) => slot.id);
		const q2OptionIdsBefore = slotsOf(db, q2Before.id).flatMap((slot) =>
			optionRows(db, q2Before.id, slot.id).map((option) => option.id)
		);
		close();

		const changed = readFixture();
		const q2 = changed.questions.find((question) => question.number === 2)!;
		(q2.slots as { answer: string }[])[1].answer = '1,105';

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toBe(
			[
				'Persisted Quiz "Sample General History" (sample-general-history): 4 question(s) ' +
					'(0 added, 3 kept, 0 edited, 1 reset, 0 removed).',
				'Kept 6 reply(s); reset 4 reply(s); 1 learner(s) lost at least one reply.',
				'Continuation open runs created: 1. Completed results left with missing answers: 1.',
				'Pruned 1 Feedback Run(s); removed 0 for an empty snapshot.',
				'Other Quizzes, accounts, Group memberships and Tour content were kept.',
				''
			].join('\n')
		);

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const q2After = questionAt(after.db, updated.id, 2);
			expect(slotsOf(after.db, q2After.id).map((slot) => slot.id)).not.toEqual(
				q2SlotIdsBefore
			);
			expect(
				slotsOf(after.db, q2After.id).flatMap((slot) =>
					optionRows(after.db, q2After.id, slot.id).map((option) => option.id)
				)
			).not.toEqual(q2OptionIdsBefore);
			expect(slotsOf(after.db, q2After.id)[1].answer).toBe('1,105');

			const blind = after.db.select().from(blindRuns).where(eq(blindRuns.id, blindId)).get()!;
			expect(blind.status).toBe('completed');
			expect(blind.completedAt).toBe(20);
			const blindQuestions = blindReplyRows(after.db, blindId).map((reply) => reply.questionId);
			expect(blindQuestions).not.toContain(q2Before.id);
			expect(blindQuestions).toHaveLength(3);

			const feedbackQuestions = feedbackReplyRows(after.db, feedbackId).map(
				(reply) => reply.questionId
			);
			expect(feedbackQuestions).not.toContain(q2Before.id);
			expect(feedbackQuestions).toHaveLength(3);
			expect(snapshotNumbers(after.db, feedbackId)).toEqual([1, 3, 4]);
		} finally {
			after.close();
		}
	});

	it('resets a Question when its Slot count, Slot positions or slotted shape change', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8103);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const q4OptionIdsBefore = optionsForQuestion(db, questionAt(db, quiz.id, 4).id).map(
			(option) => option.id
		);
		close();

		const changed = readFixture();
		const q1 = changed.questions.find((question) => question.number === 1)!;
		delete q1.answer;
		delete q1.distractors;
		q1.text = 'The invented Treaty of Sample Bay was signed in {1} and amended in {2}.';
		q1.slots = [
			{ answer: '1888', distractors: ['1848', '1868', '1908'] },
			{ answer: '1890', distractors: ['1870', '1900', '1910'] }
		];

		const q2 = changed.questions.find((question) => question.number === 2)!;
		const originalSlots = q2.slots as { answer: string; distractors: string[] }[];
		q2.slots = [originalSlots[1], originalSlots[0]];

		const q3 = changed.questions.find((question) => question.number === 3)!;
		const choice = q3.choice as { answer: string; distractors: string[] };
		delete q3.choice;
		q3.answer = choice.answer;
		q3.distractors = [...choice.distractors];

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('(0 added, 1 kept, 0 edited, 3 reset, 0 removed).');
		expect(stdout).toContain('Kept 1 reply(s); reset 4 reply(s); 1 learner(s) lost at least one reply.');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			expect(slotsOf(after.db, questionAt(after.db, updated.id, 1).id)).toHaveLength(2);
			expect(slotsOf(after.db, questionAt(after.db, updated.id, 2).id).map((slot) => slot.answer)).toEqual([
				'1,104',
				'the south'
			]);
			expect(slotsOf(after.db, questionAt(after.db, updated.id, 3).id).map((slot) => slot.answer)).toEqual([
				'Count the bags at every stop, keep the group together, and remind guests to use the hotel safe.'
			]);
			expect(blindReplyRows(after.db, blindId).map((reply) => reply.questionId)).toEqual([
				questionAt(after.db, updated.id, 4).id
			]);
			expect(optionsForQuestion(after.db, questionAt(after.db, updated.id, 4).id).map((option) => option.id)).toEqual(
				q4OptionIdsBefore
			);
		} finally {
			after.close();
		}
	});

	it('resets malformed stored Option data instead of keeping replies', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8104);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const q4 = questionAt(db, quiz.id, 4);
		const q4Options = optionsForQuestion(db, q4.id);
		db.update(quizOptions)
			.set({ isCorrect: true })
			.where(eq(quizOptions.id, q4Options[0].id))
			.run();
		db.update(quizOptions)
			.set({ isCorrect: true })
			.where(eq(quizOptions.id, q4Options[1].id))
			.run();
		close();

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', FIXTURE]);
		expect(status).toBe(0);
		expect(stdout).toContain('(0 added, 3 kept, 0 edited, 1 reset, 0 removed).');
		expect(stdout).toContain('Kept 4 reply(s); reset 1 reply(s); 1 learner(s) lost at least one reply.');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const q4After = questionAt(after.db, updated.id, 4);
			expectOptionSet(after.db, q4After.id, null, '24');
			const q2After = questionAt(after.db, updated.id, 2);
			expect(blindReplyRows(after.db, blindId).map((reply) => reply.questionId)).toEqual([
				questionAt(after.db, updated.id, 1).id,
				q2After.id,
				q2After.id,
				questionAt(after.db, updated.id, 3).id
			]);
		} finally {
			after.close();
		}
	});

	it('keeps surviving replies when Questions are added or removed', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8105);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const feedbackId = addFeedbackRun(db, {
			quizId: quiz.id,
			accountId,
			blindRunId: blindId,
			questionIds: [questionAt(db, quiz.id, 2).id, questionAt(db, quiz.id, 4).id]
		});
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 2).id, true);
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 4).id, true);
		const removedQuestionId = questionAt(db, quiz.id, 2).id;
		close();

		const changed = readFixture();
		changed.questions = changed.questions.filter((question) => question.number !== 2);
		changed.questions.push({
			number: 5,
			text: 'What is the invented Sample Trail colour?',
			choice: { answer: 'teal', distractors: ['amber', 'violet', 'scarlet'] }
		});

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('(1 added, 3 kept, 0 edited, 0 reset, 1 removed).');
		expect(stdout).toContain('Kept 4 reply(s); reset 4 reply(s); 1 learner(s) lost at least one reply.');
		expect(stdout).toContain('Pruned 1 Feedback Run(s); removed 0 for an empty snapshot.');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			expect(questionsOf(after.db, updated.id).map((question) => question.number)).toEqual([
				1, 3, 4, 5
			]);
			expect(
				after.db.select().from(quizQuestions).where(eq(quizQuestions.id, removedQuestionId)).all()
			).toEqual([]);
			expect(blindReplyRows(after.db, blindId).map((reply) => reply.questionId)).toEqual([
				questionAt(after.db, updated.id, 1).id,
				questionAt(after.db, updated.id, 3).id,
				questionAt(after.db, updated.id, 4).id
			]);
			expect(feedbackReplyRows(after.db, feedbackId).map((reply) => reply.questionId)).toEqual([
				questionAt(after.db, updated.id, 4).id
			]);
			expect(snapshotNumbers(after.db, feedbackId)).toEqual([4]);

			const added = questionAt(after.db, updated.id, 5);
			expect(
				after.db
					.select()
					.from(blindReplyChoices)
					.where(eq(blindReplyChoices.questionId, added.id))
					.all()
			).toEqual([]);
			expect(after.db.select().from(blindRuns).where(eq(blindRuns.id, blindId)).get()?.status).toBe(
				'completed'
			);
		} finally {
			after.close();
		}
	});

	it('seeds a continuation with surviving replies after a changed correct answer', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8110);
		const completedId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, completedId, question.id, question.number !== 4);
		}
		const q2Before = questionAt(db, quiz.id, 2);
		const survivingBefore = blindReplyRows(db, completedId).filter(
			(reply) => reply.questionId !== q2Before.id
		);
		close();

		const changed = readFixture();
		const q2 = changed.questions.find((question) => question.number === 2)!;
		(q2.slots as { answer: string }[])[1].answer = '1,105';

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('Continuation open runs created: 1');
		expect(stdout).toContain('Completed results left with missing answers: 1');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const q2After = questionAt(after.db, updated.id, 2);
			const runs = blindRunsFor(after.db, updated.id, accountId);
			expect(runs).toHaveLength(2);
			expect(runs.find((run) => run.status === 'completed')).toMatchObject({
				id: completedId,
				status: 'completed'
			});

			const continuation = runs.find((run) => run.status === 'incomplete')!;
			expect(continuation.completedAt).toBeNull();
			const seeded = blindReplyRows(after.db, continuation.id);
			expect(replyIdentity(seeded)).toEqual(replyIdentity(survivingBefore));
			expect(seeded.some((reply) => reply.questionId === q2After.id)).toBe(false);
		} finally {
			after.close();
		}
	});

	it("keeps a Don't know marker through text and Distractor edits and drops it when its Question resets", () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const { accountId, completedId, markedQuestion } = seedCompletedRunWithDontKnow(db, {
			quizId: quiz.id,
			telegramId: 8117,
			markedNumber: 1
		});
		close();

		const edited = readFixture();
		const editedQ1 = edited.questions.find((question) => question.number === 1)!;
		editedQ1.text = 'Edited: in what year was the invented Treaty of Sample Bay signed?';
		editedQ1.distractors = ['1849', '1869', '1909'];
		const editedQ2 = edited.questions.find((question) => question.number === 2)!;
		(editedQ2.slots as { distractors: string[] }[])[0].distractors[0] = 'the far north';
		const first = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, edited)]);
		expect(first.status).toBe(0);
		expect(first.stdout).toContain('(0 added, 4 kept, 2 edited, 0 reset, 0 removed).');
		expect(first.stdout).toContain('Kept 5 reply(s); reset 0 reply(s); 0 learner(s) lost at least one reply.');
		expect(first.stdout).toContain('Continuation open runs created: 0');

		const kept = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(kept.db, 'sample-general-history')!;
			const q1 = questionAt(kept.db, updated.id, 1);
			expect(q1.text).toBe('Edited: in what year was the invented Treaty of Sample Bay signed?');
			const q1Slot = slotsOf(kept.db, q1.id)[0];
			expect(
				optionRows(kept.db, q1.id, q1Slot.id)
					.filter((option) => !option.isCorrect)
					.map((option) => option.text)
					.sort()
			).toEqual(['1849', '1869', '1909']);
			expect(blindDontKnowRows(kept.db, completedId).map((row) => row.questionId)).toEqual([
				markedQuestion.id
			]);
			expect(blindRunsFor(kept.db, updated.id, accountId)).toHaveLength(1);
		} finally {
			kept.close();
		}

		const changed = readFixture();
		const changedQ1 = changed.questions.find((question) => question.number === 1)!;
		changedQ1.answer = '1889';
		const reset = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed, 'changed.yaml')]);
		expect(reset.status).toBe(0);
		expect(reset.stdout).toContain('Kept 4 reply(s); reset 1 reply(s); 1 learner(s) lost at least one reply.');
		expect(reset.stdout).toContain('Continuation open runs created: 1');

		const afterReset = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(afterReset.db, 'sample-general-history')!;
			expect(blindDontKnowRows(afterReset.db, completedId)).toEqual([]);
			const continuation = blindRunsFor(afterReset.db, updated.id, accountId).find(
				(run) => run.status === 'incomplete'
			)!;
			expect(blindDontKnowRows(afterReset.db, continuation.id)).toEqual([]);
			expect(blindReplyRows(afterReset.db, continuation.id)).toHaveLength(4);
		} finally {
			afterReset.close();
		}
	});

	it("drops a Don't know marker when its Question's Slot shape changes", () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const { accountId, completedId } = seedCompletedRunWithDontKnow(db, {
			quizId: quiz.id,
			telegramId: 8119,
			markedNumber: 2
		});
		close();

		const changed = readFixture();
		const q2 = changed.questions.find((question) => question.number === 2)!;
		q2.text =
			'The invented Sample Harbour lies at {1}, covers {2} square kilometres and spans {3} bridges.';
		(q2.slots as { answer: string; distractors: string[] }[]).push({
			answer: 'three',
			distractors: ['two', 'four', 'five']
		});
		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('Kept 3 reply(s); reset 1 reply(s); 1 learner(s) lost at least one reply.');
		expect(stdout).toContain('Continuation open runs created: 1');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			expect(blindDontKnowRows(after.db, completedId)).toEqual([]);
			const continuation = blindRunsFor(after.db, updated.id, accountId).find(
				(run) => run.status === 'incomplete'
			)!;
			expect(blindDontKnowRows(after.db, continuation.id)).toEqual([]);
			expect(blindReplyRows(after.db, continuation.id)).toHaveLength(3);
		} finally {
			after.close();
		}
	});

	it("drops a Don't know marker when its Question is removed without seeding a continuation", () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const { accountId, completedId } = seedCompletedRunWithDontKnow(db, {
			quizId: quiz.id,
			telegramId: 8120,
			markedNumber: 1
		});
		close();

		const changed = readFixture();
		changed.questions = changed.questions.filter((question) => question.number !== 1);
		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('(0 added, 3 kept, 0 edited, 0 reset, 1 removed).');
		expect(stdout).toContain('Kept 4 reply(s); reset 1 reply(s); 1 learner(s) lost at least one reply.');
		expect(stdout).toContain('Continuation open runs created: 0');
		expect(stdout).toContain('Completed results left with missing answers: 0');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			expect(blindDontKnowRows(after.db, completedId)).toEqual([]);
			expect(blindRunsFor(after.db, updated.id, accountId)).toHaveLength(1);
			expect(blindReplyRows(after.db, completedId)).toHaveLength(4);
		} finally {
			after.close();
		}
	});

	it("seeds a continuation with a surviving Don't know marker after another Question resets", () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const { accountId, completedId, markedQuestion } = seedCompletedRunWithDontKnow(db, {
			quizId: quiz.id,
			telegramId: 8118,
			markedNumber: 1
		});
		close();

		const changed = readFixture();
		const q2 = changed.questions.find((question) => question.number === 2)!;
		(q2.slots as { answer: string }[])[1].answer = '1,105';
		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('Kept 3 reply(s); reset 2 reply(s); 1 learner(s) lost at least one reply.');
		expect(stdout).toContain('Continuation open runs created: 1');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const continuation = blindRunsFor(after.db, updated.id, accountId).find(
				(run) => run.status === 'incomplete'
			)!;
			expect(blindDontKnowRows(after.db, continuation.id).map((row) => row.questionId)).toEqual([
				markedQuestion.id
			]);
			expect(blindReplyRows(after.db, continuation.id)).toHaveLength(2);
		} finally {
			after.close();
		}
	});

	it('seeds a continuation when a Question is added', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8111);
		const completedId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, completedId, question.id, true);
		}
		const survivingBefore = blindReplyRows(db, completedId);
		close();

		const changed = readFixture();
		changed.questions.push({
			number: 5,
			text: 'What is the invented Sample Trail colour?',
			choice: { answer: 'teal', distractors: ['amber', 'violet', 'scarlet'] }
		});

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('Continuation open runs created: 1');
		expect(stdout).toContain('Completed results left with missing answers: 1');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const added = questionAt(after.db, updated.id, 5);
			const continuation = blindRunsFor(after.db, updated.id, accountId).find(
				(run) => run.status === 'incomplete'
			)!;
			const seeded = blindReplyRows(after.db, continuation.id);
			expect(replyIdentity(seeded)).toEqual(replyIdentity(survivingBefore));
			expect(seeded.some((reply) => reply.questionId === added.id)).toBe(false);
		} finally {
			after.close();
		}
	});

	it('does not seed a continuation when a removal leaves every current Question answered', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8112);
		const completedId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, completedId, question.id, true);
		}
		close();

		const changed = readFixture();
		changed.questions = changed.questions.filter((question) => question.number !== 2);

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('Continuation open runs created: 0');
		expect(stdout).toContain('Completed results left with missing answers: 0');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const runs = blindRunsFor(after.db, updated.id, accountId);
			expect(runs).toEqual([expect.objectContaining({ id: completedId, status: 'completed' })]);
			expect(blindReplyRows(after.db, completedId)).toHaveLength(3);
		} finally {
			after.close();
		}
	});

	it('leaves an existing open run untouched and never seeds it', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const openAccountId = addAccount(db, 8113);
		const seedAccountId = addAccount(db, 8114);
		const openCompletedId = addBlindRun(db, {
			quizId: quiz.id,
			accountId: openAccountId,
			status: 'completed'
		});
		const seedCompletedId = addBlindRun(db, {
			quizId: quiz.id,
			accountId: seedAccountId,
			status: 'completed'
		});
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, openCompletedId, question.id, true);
			answerBlind(db, seedCompletedId, question.id, true);
		}
		const emptyOpenId = addBlindRun(db, {
			quizId: quiz.id,
			accountId: openAccountId,
			status: 'incomplete'
		});
		close();

		const changed = readFixture();
		const q2 = changed.questions.find((question) => question.number === 2)!;
		(q2.slots as { answer: string }[])[1].answer = '1,105';

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('Continuation open runs created: 1');
		expect(stdout).toContain('Completed results left with missing answers: 2');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const untouched = blindRunsFor(after.db, updated.id, openAccountId);
			expect(untouched).toHaveLength(2);
			expect(untouched.find((run) => run.status === 'incomplete')).toMatchObject({
				id: emptyOpenId,
				status: 'incomplete'
			});
			expect(blindReplyRows(after.db, emptyOpenId)).toEqual([]);

			const seeded = blindRunsFor(after.db, updated.id, seedAccountId);
			expect(seeded).toHaveLength(2);
			const continuation = seeded.find((run) => run.status === 'incomplete')!;
			expect(blindReplyRows(after.db, continuation.id)).toHaveLength(3);
		} finally {
			after.close();
		}
	});

	it('seeds a continuation for a completed result already missing answers before re-persisting', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8115);
		const completedId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			if (question.number !== 2) answerBlind(db, completedId, question.id, true);
		}
		const survivingBefore = blindReplyRows(db, completedId);
		close();

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', FIXTURE]);
		expect(status).toBe(0);
		expect(stdout).toContain('Continuation open runs created: 1');
		expect(stdout).toContain('Completed results left with missing answers: 1');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, 'sample-general-history')!;
			const runs = blindRunsFor(after.db, updated.id, accountId);
			expect(runs).toHaveLength(2);
			expect(runs.find((run) => run.status === 'completed')).toMatchObject({
				id: completedId,
				status: 'completed'
			});

			const continuation = runs.find((run) => run.status === 'incomplete')!;
			expect(replyIdentity(blindReplyRows(after.db, continuation.id))).toEqual(
				replyIdentity(survivingBefore)
			);
			expect(blindReplyRows(after.db, completedId)).toEqual(survivingBefore);
		} finally {
			after.close();
		}
	});

	it('deletes a Feedback Run whose snapshot becomes empty', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8106);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const feedbackId = addFeedbackRun(db, {
			quizId: quiz.id,
			accountId,
			blindRunId: blindId,
			questionIds: [questionAt(db, quiz.id, 2).id, questionAt(db, quiz.id, 4).id]
		});
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 2).id, true);
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 4).id, true);
		close();

		const changed = readFixture();
		for (const question of changed.questions) {
			if (question.number === 2) {
				(question.slots as { answer: string }[])[1].answer = '1,105';
			}
			if (question.number === 4) {
				(question.choice as { answer: string }).answer = '25';
			}
		}

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, changed)]);
		expect(status).toBe(0);
		expect(stdout).toContain('(0 added, 2 kept, 0 edited, 2 reset, 0 removed).');
		expect(stdout).toContain('Kept 2 reply(s); reset 6 reply(s); 1 learner(s) lost at least one reply.');
		expect(stdout).toContain('Pruned 0 Feedback Run(s); removed 1 for an empty snapshot.');

		const after = openDatabase(devFile(cwd));
		try {
			expect(
				after.db.select().from(feedbackRuns).where(eq(feedbackRuns.id, feedbackId)).all()
			).toEqual([]);
			expect(
				after.db
					.select()
					.from(feedbackRunQuestions)
					.where(eq(feedbackRunQuestions.runId, feedbackId))
					.all()
			).toEqual([]);
			expect(
				after.db
					.select()
					.from(feedbackReplyChoices)
					.where(eq(feedbackReplyChoices.runId, feedbackId))
					.all()
			).toEqual([]);
			expect(after.db.select().from(blindRuns).where(eq(blindRuns.id, blindId)).get()?.status).toBe(
				'completed'
			);
		} finally {
			after.close();
		}
	});

	it('a different quiz_code creates a different Quiz and leaves the old one untouched', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8107);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		answerBlind(db, blindId, questionAt(db, quiz.id, 1).id, true);
		const oldQuestions = questionsOf(db, quiz.id);
		const oldRuns = db.select().from(blindRuns).where(eq(blindRuns.quizId, quiz.id)).all();
		close();

		const renamedCode = readFixture();
		renamedCode.quiz_code = 'renamed-sample-history';
		renamedCode.name = 'Renamed Sample History';
		const { status } = runPersist(cwd, [
			'--dev',
			'--file',
			writeQuiz(cwd, renamedCode, 'renamed.yaml')
		]);

		expect(status).toBe(0);
		const { db: after, close: closeAfter } = openDatabase(devFile(cwd));
		expect(quizRow(after, 'sample-general-history')).toEqual(quiz);
		expect(questionsOf(after, quiz.id)).toEqual(oldQuestions);
		expect(after.select().from(blindRuns).where(eq(blindRuns.quizId, quiz.id)).all()).toEqual(
			oldRuns
		);
		expect(quizRow(after, 'renamed-sample-history')).toEqual(
			expect.objectContaining({ name: 'Renamed Sample History' })
		);
		closeAfter();
	});
});

describe('quiz:persist prod safety', () => {
	it('shows the full prod summary and report and proceeds on the typed word prod', () => {
		const cwd = tempDir();
		provisionGroups(cwd, prodFile(cwd));
		expect(
			runPersist(cwd, ['--prod', '--file', FIXTURE], {
				stdin: 'prod\n',
				env: prodEnv(cwd)
			}).status
		).toBe(0);

		const { db, close } = openDatabase(prodFile(cwd));
		const quiz = quizRow(db, 'sample-general-history')!;
		const accountId = addAccount(db, 8400);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		close();

		const changed = readFixture();
		changed.name = 'Changed Sample General History';
		const q1 = changed.questions.find((question) => question.number === 1)!;
		q1.text = 'Edited: in what year was the invented Treaty of Sample Bay signed?';
		changed.questions = changed.questions.filter((question) => question.number !== 2);
		changed.questions.push({
			number: 5,
			text: 'Invented extra Question?',
			choice: { answer: 'a', distractors: ['b', 'c', 'd'] }
		});

		const { status, stdout } = runPersist(
			cwd,
			['--prod', '--file', writeQuiz(cwd, changed)],
			{
				stdin: 'prod\n',
				env: prodEnv(cwd)
			}
		);

		expect(status).toBe(0);
		expect(stdout).toBe(
			[
				'quiz:persist will update the Quiz "Changed Sample General History" (sample-general-history):',
				'  Questions added: 1',
				'  Questions kept: 3 (1 edited)',
				'  Questions reset: 0',
				'  Questions removed: 1',
				'  Replies kept: 3',
				'  Replies reset: 2',
				'  Learners losing a reply: 1',
				'  Continuation open runs created: 1',
				'  Completed results left with missing answers: 1',
				'  Feedback Runs pruned: 0',
				'  Feedback Runs removed for an empty snapshot: 0',
				'  Accounts, Group memberships and Tour content are kept.',
				'Type "prod" to proceed: ' +
					'Persisted Quiz "Changed Sample General History" (sample-general-history): 4 question(s) ' +
					'(1 added, 3 kept, 1 edited, 0 reset, 1 removed).',
				'Kept 3 reply(s); reset 2 reply(s); 1 learner(s) lost at least one reply.',
				'Continuation open runs created: 1. Completed results left with missing answers: 1.',
				'Pruned 0 Feedback Run(s); removed 0 for an empty snapshot.',
				'Other Quizzes, accounts, Group memberships and Tour content were kept.',
				''
			].join('\n')
		);

		const { db: after, close: closeAfter } = openDatabase(prodFile(cwd));
		const updated = quizRow(after, 'sample-general-history')!;
		expect(updated.name).toBe('Changed Sample General History');
		expect(after.select().from(blindRuns).where(eq(blindRuns.id, blindId)).get()?.status).toBe(
			'completed'
		);
		expect(blindReplyRows(after, blindId)).toHaveLength(3);
		expect(questionAt(after, updated.id, 1).text).toBe(
			'Edited: in what year was the invented Treaty of Sample Bay signed?'
		);
		expect(questionAt(after, updated.id, 5)).toBeTruthy();
		closeAfter();
	});

	it('a wrong answer aborts nonzero with nothing written', () => {
		const cwd = tempDir();
		provisionGroups(cwd, prodFile(cwd));
		expect(
			runPersist(cwd, ['--prod', '--file', FIXTURE], {
				stdin: 'prod\n',
				env: prodEnv(cwd)
			}).status
		).toBe(0);
		const before = snapshotOf(prodFile(cwd));

		const changed = readFixture();
		changed.name = 'Must Not Be Written';
		const { status, stdout, stderr } = runPersist(cwd, [
			'--prod',
			'--file',
			writeQuiz(cwd, changed)
		], {
			stdin: 'yes\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toContain('Questions kept: 4 (0 edited)');
		expect(stdout).toContain('Type "prod" to proceed');
		expect(stderr).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('EOF on stdin aborts nonzero with nothing written', () => {
		const cwd = tempDir();
		provisionGroups(cwd, prodFile(cwd));
		expect(
			runPersist(cwd, ['--prod', '--file', FIXTURE], {
				stdin: 'prod\n',
				env: prodEnv(cwd)
			}).status
		).toBe(0);
		const before = snapshotOf(prodFile(cwd));

		const changed = readFixture();
		changed.name = 'Must Not Be Written Either';
		const { status, stdout, stderr } = runPersist(cwd, [
			'--prod',
			'--file',
			writeQuiz(cwd, changed)
		], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toContain('Type "prod" to proceed');
		expect(stderr).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('dev never prompts or shows the prod summary', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const changed = readFixture();
		changed.name = 'Dev Replacement';
		const { status, stdout } = runPersist(cwd, [
			'--dev',
			'--file',
			writeQuiz(cwd, changed)
		], {
			stdin: ''
		});

		expect(status).toBe(0);
		expect(stdout).not.toContain('Type "prod" to proceed');
		expect(stdout).not.toContain('Questions kept:');
		expect(stdout).toContain('Persisted Quiz "Dev Replacement"');
	});
});

describe('quiz:persist prerequisites leave everything untouched', () => {
	it('a missing Quiz file fails nonzero with nothing written', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		const before = snapshotOf(devFile(cwd));

		const { status, stderr } = runPersist(cwd, [
			'--dev',
			'--file',
			join(cwd, 'missing.yaml')
		]);

		expect(status).toBe(1);
		expect(stderr).toMatch(/Quiz file not found/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('an invalid Quiz file fails nonzero naming the path and offending path', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		const before = snapshotOf(devFile(cwd));
		const invalid = readFixture();
		invalid.questions[1].number = 1;

		const { status, stderr } = runPersist(cwd, [
			'--dev',
			'--file',
			writeQuiz(cwd, invalid)
		]);

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid quiz file');
		expect(stderr).toContain('quiz.yaml');
		expect(stderr).toContain('questions.1.number');
		expect(stderr).toContain('duplicate question number');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('missing Distractors fail, name the Question and Slot or choice, and point at parse', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		const before = snapshotOf(devFile(cwd));
		const missing = {
			quiz_code: 'missing-distractors',
			name: 'Missing Distractors',
			questions: [
				{ number: 1, text: 'Invented shorthand?', answer: 'a' },
				{ number: 2, text: 'Invented {1} and {2}?', slots: [{ answer: 'b' }, { answer: 'c' }] },
				{ number: 3, text: 'Invented choice?', choice: { answer: 'd', distractors: ['e', 'f'] } }
			]
		};

		const { status, stderr } = runPersist(cwd, [
			'--dev',
			'--file',
			writeQuiz(cwd, missing)
		]);

		expect(status).toBe(1);
		expect(stderr).toContain('not playable');
		expect(stderr).toContain('Question 1 (Slot 1)');
		expect(stderr).toContain('Question 2 (Slot 1)');
		expect(stderr).toContain('Question 2 (Slot 2)');
		expect(stderr).toContain('Question 3 (choice)');
		expect(stderr).toContain('questions[1].slots[1].distractors');
		expect(stderr).toContain('quiz:parse:distractors');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('a missing database fails without creating a file and points at db:init', () => {
		const cwd = tempDir();

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(1);
		expect(stderr).toContain('does not exist');
		expect(stderr).toContain('pnpm db:init --dev');
		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('an uninitialized database fails without being migrated and points at db:init', () => {
		const cwd = tempDir();
		mkdirSync(join(cwd, 'data'), { recursive: true });
		writeFileSync(devFile(cwd), '');
		const bytes = readFileSync(devFile(cwd));

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(1);
		expect(stderr).toContain('schema is incomplete');
		expect(stderr).toContain('pnpm db:init --dev');
		expect(readFileSync(devFile(cwd))).toEqual(bytes);
	});
});

describe('quiz:persist Admin-touched guard', () => {
	it('dev flagged Quiz aborts with no stdin, wrong code, EOF and non-TTY input without writing', async () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, QUIZ_CODE)!;
		const accountId = addAccount(db, 8130);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const feedbackId = addFeedbackRun(db, {
			quizId: quiz.id,
			accountId,
			blindRunId: blindId,
			questionIds: [questionAt(db, quiz.id, 1).id]
		});
		answerFeedback(db, feedbackId, questionAt(db, quiz.id, 1).id, true);
		close();

		markAdminTouched(devFile(cwd), QUIZ_CODE);
		const before = snapshotOf(devFile(cwd));

		const noStdin = runPersist(cwd, ['--dev', '--file', FIXTURE]);
		expect(noStdin.status).toBe(1);
		expect(noStdin.stdout).toContain('Sample General History');
		expect(noStdin.stdout).toContain(QUIZ_CODE);
		expect(noStdin.stderr).toMatch(/Aborted/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);

		const nonTty = runPersist(cwd, ['--dev', '--file', FIXTURE], {
			stdin: `${QUIZ_CODE}\n`
		});
		expect(nonTty.status).toBe(1);
		expect(nonTty.stdout).toContain('interactive terminal');
		expect(nonTty.stderr).toMatch(/Aborted/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);

		const wrongCode = await runPersistTty(cwd, ['--dev', '--file', FIXTURE], {
			stdin: 'Sample General History\n'
		});
		expect(wrongCode.status).toBe(1);
		expect(wrongCode.stdout).toContain(QUIZ_CODE);
		expect(`${wrongCode.stdout}${wrongCode.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);

		const eof = await runPersistTty(cwd, ['--dev', '--file', FIXTURE]);
		expect(eof.status).toBe(1);
		expect(`${eof.stdout}${eof.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('dev flagged Quiz confirmed with the exact quiz_code applies ADR 0011 rules and clears the flag', async () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, QUIZ_CODE)!;
		const accountId = addAccount(db, 8131);
		const blindId = addBlindRun(db, { quizId: quiz.id, accountId, status: 'completed' });
		for (const question of questionsOf(db, quiz.id)) {
			answerBlind(db, blindId, question.id, true);
		}
		const q1Before = questionAt(db, quiz.id, 1);
		const q1OptionIdsBefore = optionsForQuestion(db, q1Before.id).map((option) => option.id);
		const q3Before = questionAt(db, quiz.id, 3);
		const q3OptionIdsBefore = optionsForQuestion(db, q3Before.id).map((option) => option.id);
		const blindBefore = blindReplyRows(db, blindId);
		close();

		markAdminTouched(devFile(cwd), QUIZ_CODE);
		const changed = readFixture();
		changed.name = 'Dev Guard Replacement';
		const q1 = changed.questions.find((question) => question.number === 1)!;
		q1.text = 'Admin-overwritten text for the invented Treaty of Sample Bay?';
		const q3 = changed.questions.find((question) => question.number === 3)!;
		(q3.choice as { answer: string }).answer = 'A brand new corrected whole answer.';
		const changedFile = writeQuiz(cwd, changed, 'flagged-dev.yaml');

		const { status, stdout, stderr } = await runPersistTty(
			cwd,
			['--dev', '--file', changedFile],
			{ stdin: `${QUIZ_CODE}\n` }
		);

		expect(status).toBe(0);
		expect(stderr).toBe('');
		expect(stdout).toContain('Admin-touched Quiz');
		expect(stdout).toContain('Dev Guard Replacement');
		expect(stdout).toContain(
			'Persisted Quiz "Dev Guard Replacement" (sample-general-history): 4 question(s) ' +
				'(0 added, 3 kept, 1 edited, 1 reset, 0 removed).'
		);
		expect(stdout).toContain('Kept 4 reply(s); reset 1 reply(s); 1 learner(s) lost at least one reply.');
		expect(stdout).toContain('Continuation open runs created: 1.');

		const after = openDatabase(devFile(cwd));
		try {
			const updated = quizRow(after.db, QUIZ_CODE)!;
			expect(updated.name).toBe('Dev Guard Replacement');
			expect(updated.adminTouched).toBe(false);

			const q1After = questionAt(after.db, updated.id, 1);
			expect(q1After.text).toBe('Admin-overwritten text for the invented Treaty of Sample Bay?');
			expect(optionsForQuestion(after.db, q1After.id).map((option) => option.id)).toEqual(
				q1OptionIdsBefore
			);

			const q3After = questionAt(after.db, updated.id, 3);
			expect(slotsOf(after.db, q3After.id)).toEqual([]);
			expect(
				optionsForQuestion(after.db, q3After.id)
					.filter((option) => option.isCorrect)
					.map((option) => option.text)
			).toEqual(['A brand new corrected whole answer.']);
			expect(optionsForQuestion(after.db, q3After.id).map((option) => option.id)).not.toEqual(
				q3OptionIdsBefore
			);

			const blindAfter = blindReplyRows(after.db, blindId);
			expect(blindAfter.map((reply) => reply.questionId)).not.toContain(q3Before.id);
			expect(blindAfter).toHaveLength(blindBefore.length - 1);
		} finally {
			after.close();
		}
	});

	it('a failed confirmed persist rolls back the admin_touched clear', async () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);
		markAdminTouched(devFile(cwd), QUIZ_CODE);

		const { db, close } = openDatabase(devFile(cwd));
		try {
			db.run(
				sql.raw(
					"CREATE TRIGGER fail_question_update BEFORE UPDATE ON quiz_questions " +
						"BEGIN SELECT RAISE(ABORT, 'forced persist failure'); END"
				)
			);
		} finally {
			close();
		}
		const before = snapshotOf(devFile(cwd));

		const changed = readFixture();
		const q1 = changed.questions.find((question) => question.number === 1)!;
		q1.text = 'This edit must fail and roll back.';
		const result = await runPersistTty(
			cwd,
			['--dev', '--file', writeQuiz(cwd, changed)],
			{ stdin: `${QUIZ_CODE}\n` }
		);

		expect(result.status).toBe(1);
		expect(`${result.stdout}${result.stderr}`).toContain('forced persist failure');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
		const after = openDatabase(devFile(cwd));
		try {
			expect(quizRow(after.db, QUIZ_CODE)?.adminTouched).toBe(true);
		} finally {
			after.close();
		}
	});

	it('prod flagged Quiz requires both the exact quiz_code and prod before writing', async () => {
		const cwd = tempDir();
		provisionGroups(cwd, prodFile(cwd));
		expect(
			runPersist(cwd, ['--prod', '--file', FIXTURE], {
				stdin: 'prod\n',
				env: prodEnv(cwd)
			}).status
		).toBe(0);
		markAdminTouched(prodFile(cwd), QUIZ_CODE);
		const before = snapshotOf(prodFile(cwd));

		const changed = readFixture();
		changed.name = 'Prod Guard Replacement';
		const changedFile = writeQuiz(cwd, changed, 'flagged-prod.yaml');

		const codeOnly = await runPersistTty(
			cwd,
			['--prod', '--file', changedFile],
			{ stdin: `${QUIZ_CODE}\n`, env: prodEnv(cwd) }
		);
		expect(codeOnly.status).toBe(1);
		expect(codeOnly.stdout).toContain('Questions kept: 4');
		expect(`${codeOnly.stdout}${codeOnly.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		const prodOnly = await runPersistTty(
			cwd,
			['--prod', '--file', changedFile],
			{ stdin: 'prod\n', env: prodEnv(cwd) }
		);
		expect(prodOnly.status).toBe(1);
		expect(`${prodOnly.stdout}${prodOnly.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		const wrongCode = await runPersistTty(
			cwd,
			['--prod', '--file', changedFile],
			{ stdin: `wrong-code\nprod\n`, env: prodEnv(cwd) }
		);
		expect(wrongCode.status).toBe(1);
		expect(`${wrongCode.stdout}${wrongCode.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		const wrongProd = await runPersistTty(
			cwd,
			['--prod', '--file', changedFile],
			{ stdin: `${QUIZ_CODE}\nyes\n`, env: prodEnv(cwd) }
		);
		expect(wrongProd.status).toBe(1);
		expect(`${wrongProd.stdout}${wrongProd.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		const nonTty = runPersist(cwd, ['--prod', '--file', changedFile], {
			stdin: `${QUIZ_CODE}\nprod\n`,
			env: prodEnv(cwd)
		});
		expect(nonTty.status).toBe(1);
		expect(nonTty.stdout).toContain('interactive terminal');
		expect(nonTty.stderr).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		for (const [index, [stdin, name]] of (
			[
				[`prod\n${QUIZ_CODE}\n`, 'Prod Guard Replacement'],
				[`${QUIZ_CODE}\nprod\n`, 'Prod Guard Replacement Again']
			] as const
		).entries()) {
			markAdminTouched(prodFile(cwd), QUIZ_CODE);
			const confirmationFile = writeQuiz(
				cwd,
				{ ...readFixture(), name },
				`confirmed-prod-${index}.yaml`
			);
			const confirmed = await runPersistTty(
				cwd,
				['--prod', '--file', confirmationFile],
				{ stdin, env: prodEnv(cwd) }
			);
			expect(confirmed.status).toBe(0);
			expect(confirmed.stdout).toContain('Questions kept: 4');
			expect(confirmed.stdout).toContain(`Persisted Quiz "${name}"`);
			expect(confirmed.stdout).toContain('Other Quizzes, accounts, Group memberships and Tour content were kept.');

			const after = openDatabase(prodFile(cwd));
			try {
				const updated = quizRow(after.db, QUIZ_CODE)!;
				expect(updated.name).toBe(name);
				expect(updated.adminTouched).toBe(false);
			} finally {
				after.close();
			}
		}
	});
});

/** Asserts four stored Options, one correct, with the expected correct text. */
function expectOptionSet(
	db: SusaninDatabase,
	questionId: number,
	slotId: number | null,
	correctAnswer: string
): void {
	const options = optionRows(db, questionId, slotId);
	expect(options).toHaveLength(4);
	expect(options.filter((option) => option.isCorrect)).toHaveLength(1);
	expect(options.find((option) => option.isCorrect)?.text).toBe(correctAnswer);
	expect(new Set(options.map((option) => option.text)).size).toBe(4);
	expect(options.map((option) => option.position)).toEqual([1, 2, 3, 4]);
}

function optionsForQuestion(db: SusaninDatabase, questionId: number) {
	return db
		.select()
		.from(quizOptions)
		.where(eq(quizOptions.questionId, questionId))
		.orderBy(quizOptions.position)
		.all();
}

type OptionRow = typeof quizOptions.$inferSelect;

function dbOptions(cwd: string): OptionRow[] {
	const { db, close } = openDatabase(devFile(cwd));
	const rows = db.select().from(quizOptions).orderBy(quizOptions.id).all();
	close();
	return rows;
}

function optionSnapshot(cwd: string) {
	const { db, close } = openDatabase(devFile(cwd));
	const rows = db
		.select()
		.from(quizOptions)
		.orderBy(quizOptions.questionId, quizOptions.slotId, quizOptions.position)
		.all()
		.map((option) => [option.text, option.position, option.isCorrect]);
	close();
	return rows;
}
