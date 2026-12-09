import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { parse, stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { openDatabase, type SusaninDatabase } from '../src/db';
import {
	accounts,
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
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';

const CLI = fileURLToPath(new URL('../src/quiz/persist-cli.ts', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/quiz.yaml', import.meta.url));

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

function questionRows(db: SusaninDatabase, quizId: number) {
	return db
		.select()
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quizId))
		.orderBy(quizQuestions.number)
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

/** Adds one completed Blind Run and one Feedback Run with replies for a Quiz. */
function addProgress(db: SusaninDatabase, quizCode: string, telegramId: number) {
	const quiz = quizRow(db, quizCode);
	if (!quiz) throw new Error(`Missing quiz ${quizCode}`);
	const questions = questionRows(db, quiz.id);
	const question = questions[0];
	const option = db
		.select()
		.from(quizOptions)
		.where(eq(quizOptions.questionId, question.id))
		.all()
		.find((candidate) => candidate.slotId === null) ??
		db
			.select()
			.from(quizOptions)
			.where(eq(quizOptions.questionId, question.id))
			.all()[0];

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

	const blind = db
		.insert(blindRuns)
		.values({
			quizId: quiz.id,
			accountId: account.id,
			status: 'completed',
			startedAt: 10,
			completedAt: 20
		})
		.returning({ id: blindRuns.id })
		.get();
	if (!blind) throw new Error('Could not insert blind run');

	db.insert(blindReplyChoices)
		.values({
			runId: blind.id,
			questionId: question.id,
			slotId: option.slotId,
			optionId: option.id
		})
		.run();

	const feedback = db
		.insert(feedbackRuns)
		.values({
			quizId: quiz.id,
			accountId: account.id,
			blindRunId: blind.id,
			status: 'completed',
			startedAt: 30,
			completedAt: 40
		})
		.returning({ id: feedbackRuns.id })
		.get();
	if (!feedback) throw new Error('Could not insert feedback run');

	db.insert(feedbackRunQuestions)
		.values({ runId: feedback.id, questionId: question.id })
		.run();
	db.insert(feedbackReplyChoices)
		.values({
			runId: feedback.id,
			questionId: question.id,
			slotId: option.slotId,
			optionId: option.id
		})
		.run();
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
			'Persisted Quiz "Sample General History" (sample-general-history): 4 question(s) (4 added, 0 updated, 0 deleted).'
		);
		expect(stdout).not.toContain('Type "prod" to proceed');

		const { db, close } = openDatabase(devFile(cwd));
		const quiz = quizRow(db, 'sample-general-history');
		expect(quiz).toEqual(expect.objectContaining({ name: 'Sample General History' }));

		const questions = questionRows(db, quiz!.id);
		expect(questions.map((question) => [question.number, question.text])).toEqual([
			[1, 'In what year was the invented Treaty of Sample Bay signed?'],
			[2, 'The invented Sample Harbour lies at {1} of Example Island and covers {2} square kilometres.'],
			[3, "Which of the following lists exactly the ways the invented Guide Service protects a sample group's bags?"],
			[4, 'How many invented Sample Points does a completed Imaginary Trail earn?']
		]);

		// Question 1 shorthand: one Slot and four Options.
		const q1 = questions[0];
		const q1Slots = db.select().from(quizSlots).where(eq(quizSlots.questionId, q1.id)).all();
		expect(q1Slots).toEqual([
			expect.objectContaining({ position: 1, answer: '1888' })
		]);
		expectOptionSet(db, q1.id, q1Slots[0].id, '1888');

		// Question 2 multi-Slot: two Slots in marker order.
		const q2 = questions[1];
		const q2Slots = db
			.select()
			.from(quizSlots)
			.where(eq(quizSlots.questionId, q2.id))
			.orderBy(quizSlots.position)
			.all();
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
			expect(
				db.select().from(quizSlots).where(eq(quizSlots.questionId, question.id)).all()
			).toEqual([]);
			expectOptionSet(db, question.id, null, answer);
		}

		expect(
			db
				.select()
				.from(blindRuns)
				.where(eq(blindRuns.quizId, quiz!.id))
				.all()
		).toEqual([]);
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

	it('updates the same Quiz, deletes absent Questions and resets only its progress', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const other = readFixture();
		other.quiz_code = 'other-invented-quiz';
		other.name = 'Other Invented Quiz';
		expect(
			runPersist(cwd, ['--dev', '--file', writeQuiz(cwd, other, 'other.yaml')]).status
		).toBe(0);

		const before = snapshotOf(devFile(cwd));
		const { db, close } = openDatabase(devFile(cwd));
		addProgress(db, 'sample-general-history', 8100);
		addProgress(db, 'other-invented-quiz', 8200);
		const oldQuiz = quizRow(db, 'sample-general-history')!;
		const oldQuestionIds = questionRows(db, oldQuiz.id).map((question) => question.id);
		const otherQuestions = questionRows(db, quizRow(db, 'other-invented-quiz')!.id);
		const otherRuns = db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.quizId, quizRow(db, 'other-invented-quiz')!.id))
			.all();
		close();

		const changed = readFixture();
		changed.name = 'Renamed Sample General History';
		const q1 = changed.questions.find((question) => question.number === 1)!;
		q1.text = 'In what year was the renamed invented Treaty of Sample Bay signed?';
		changed.questions = changed.questions.filter((question) => question.number !== 2);
		changed.questions.push({
			number: 5,
			text: 'What is the invented Sample Trail colour?',
			choice: {
				answer: 'teal',
				distractors: ['amber', 'violet', 'scarlet']
			}
		});

		const { status, stdout } = runPersist(cwd, [
			'--dev',
			'--file',
			writeQuiz(cwd, changed)
		]);

		expect(status).toBe(0);
		expect(stdout).toContain(
			'(1 added, 3 updated, 1 deleted).'
		);
		expect(stdout).toContain('Reset 1 learner(s): deleted 1 Blind Run(s), 1 Feedback Run(s) and 2 reply(s).');

		const after = openDatabase(devFile(cwd));
		try {
			const quiz = quizRow(after.db, 'sample-general-history')!;
			expect(quiz.id).toBe(oldQuiz.id);
			expect(quiz.name).toBe('Renamed Sample General History');
			const questions = questionRows(after.db, quiz.id);
			expect(questions.map((question) => question.number)).toEqual([1, 3, 4, 5]);
			expect(questions[0].id).toBe(oldQuestionIds[0]);
			expect(questions[0].text).toBe(
				'In what year was the renamed invented Treaty of Sample Bay signed?'
			);
			expect(
				after.db.select().from(quizSlots).where(eq(quizSlots.questionId, oldQuestionIds[1])).all()
			).toEqual([]);
			expect(
				after.db.select().from(quizQuestions).where(eq(quizQuestions.id, oldQuestionIds[1])).all()
			).toEqual([]);

			// This Quiz's runs and replies are gone; the other Quiz keeps its rows.
			expect(
				after.db.select().from(blindRuns).where(eq(blindRuns.quizId, quiz.id)).all()
			).toEqual([]);
			expect(
				after.db.select().from(feedbackRuns).where(eq(feedbackRuns.quizId, quiz.id)).all()
			).toEqual([]);
			expect(
				after.db.select().from(quizOptions).where(eq(quizOptions.questionId, oldQuestionIds[0])).all()
			).toHaveLength(4);

			const otherQuiz = quizRow(after.db, 'other-invented-quiz')!;
			expect(questionRows(after.db, otherQuiz.id)).toEqual(otherQuestions);
			expect(
				after.db.select().from(blindRuns).where(eq(blindRuns.quizId, otherQuiz.id)).all()
			).toEqual(otherRuns);
		} finally {
			after.close();
		}

		const untouched = snapshotOf(devFile(cwd));
		expect(untouched.accounts.map((account) => account.telegramId).sort()).toEqual([
			...before.accounts.map((account) => account.telegramId),
			8100,
			8200
		]);
		expect(untouched.sections).toEqual(before.sections);
		expect(untouched.topics).toEqual(before.topics);
		expect(untouched.states).toEqual(before.states);
		expect(untouched.assignments).toEqual(before.assignments);
	});

	it('a different quiz_code creates a different Quiz and leaves the old one untouched', () => {
		const cwd = tempDir();
		provisionGroups(cwd);
		expect(runPersist(cwd, ['--dev', '--file', FIXTURE]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		addProgress(db, 'sample-general-history', 8300);
		const old = quizRow(db, 'sample-general-history')!;
		const oldQuestions = questionRows(db, old.id);
		const oldRuns = db.select().from(blindRuns).where(eq(blindRuns.quizId, old.id)).all();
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
		expect(quizRow(after, 'sample-general-history')).toEqual(old);
		expect(questionRows(after, old.id)).toEqual(oldQuestions);
		expect(after.select().from(blindRuns).where(eq(blindRuns.quizId, old.id)).all()).toEqual(
			oldRuns
		);
		expect(quizRow(after, 'renamed-sample-history')).toEqual(
			expect.objectContaining({ name: 'Renamed Sample History' })
		);
		closeAfter();
	});
});

describe('quiz:persist prod safety', () => {
	it('shows exact counts and proceeds on the typed word prod', () => {
		const cwd = tempDir();
		provisionGroups(cwd, prodFile(cwd));
		expect(
			runPersist(cwd, ['--prod', '--file', FIXTURE], {
				stdin: 'prod\n',
				env: prodEnv(cwd)
			}).status
		).toBe(0);

		const { db, close } = openDatabase(prodFile(cwd));
		addProgress(db, 'sample-general-history', 8400);
		close();

		const changed = readFixture();
		changed.name = 'Changed Sample General History';
		changed.questions = changed.questions.filter((question) => question.number !== 2);
		changed.questions.push({
			number: 5,
			text: 'Invented extra Question?',
			choice: { answer: 'a', distractors: ['b', 'c', 'd'] }
		});

		const { status, stdout } = runPersist(cwd, [
			'--prod',
			'--file',
			writeQuiz(cwd, changed)
		], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toContain('Questions added: 1');
		expect(stdout).toContain('Questions updated: 3');
		expect(stdout).toContain('Questions deleted: 1');
		expect(stdout).toContain('Learners affected: 1');
		expect(stdout).toContain('Blind Runs to destroy: 1');
		expect(stdout).toContain('Feedback Runs to destroy: 1');
		expect(stdout).toContain('Replies to destroy: 2');
		expect(stdout).toContain('Type "prod" to proceed');

		const { db: after, close: closeAfter } = openDatabase(prodFile(cwd));
		expect(quizRow(after, 'sample-general-history')?.name).toBe('Changed Sample General History');
		expect(
			after.select().from(blindRuns).where(eq(blindRuns.quizId, quizRow(after, 'sample-general-history')!.id)).all()
		).toEqual([]);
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
		expect(stdout).toContain('Questions added: 0');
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

	it('dev never prompts or shows the destruction summary', () => {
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
		expect(stdout).not.toContain('to destroy');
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
