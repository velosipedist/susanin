import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { parseContent } from '../src/content';
import { openDatabase, type SusaninDatabase } from '../src/db';
import {
	accounts,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRunQuestions,
	feedbackRuns,
	quizOptions,
	quizQuestions,
	quizzes,
	topics,
	tours
} from '../src/db/schema';
import { persistContent } from '../src/persist/persist';
import { writeMilestoneFieldStates } from '../src/store/field-states';
import {
	devFile,
	firstMilestoneOf,
	prodEnv,
	prodFile,
	provisionWalkedState,
	runCli,
	runCliAsync,
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';

const CLI = fileURLToPath(new URL('../src/progress/cli.ts', import.meta.url));
const ROOT_PACKAGE = fileURLToPath(new URL('../../../package.json', import.meta.url));
const API_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url));

function tempDir(): string {
	return makeTempDir('susanin-progress-reset-');
}

function runReset(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCli(CLI, cwd, args, options);
}

function runResetTty(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCliAsync(CLI, cwd, args, { ...options, tty: true });
}

/** Adds one Quiz with blind and feedback progress for an Account. */
function addQuizProgress(db: SusaninDatabase, accountId: number): void {
	const quiz = db
		.insert(quizzes)
		.values({ code: 'sample-history', name: 'Sample History', adminTouched: true })
		.returning({ id: quizzes.id })
		.get()!;
	const question = db
		.insert(quizQuestions)
		.values({ quizId: quiz.id, number: 1, text: 'Sample question?' })
		.returning({ id: quizQuestions.id })
		.get()!;
	const options = [0, 1, 2, 3].map(
		(index) =>
			db
				.insert(quizOptions)
				.values({
					questionId: question.id,
					slotId: null,
					position: index + 1,
					text: `Option ${index + 1}`,
					isCorrect: index === 0
				})
				.returning({ id: quizOptions.id })
				.get()!
	);
	const blindRun = db
		.insert(blindRuns)
		.values({
			quizId: quiz.id,
			accountId,
			status: 'completed',
			startedAt: 1,
			completedAt: 2
		})
		.returning({ id: blindRuns.id })
		.get()!;
	db.insert(blindReplyChoices)
		.values({
			runId: blindRun.id,
			questionId: question.id,
			slotId: null,
			optionId: options[0].id
		})
		.run();
	const feedbackRun = db
		.insert(feedbackRuns)
		.values({
			quizId: quiz.id,
			accountId,
			blindRunId: blindRun.id,
			status: 'completed',
			startedAt: 3,
			completedAt: 4
		})
		.returning({ id: feedbackRuns.id })
		.get()!;
	db.insert(feedbackRunQuestions)
		.values({ runId: feedbackRun.id, questionId: question.id })
		.run();
	db.insert(feedbackReplyChoices)
		.values({
			runId: feedbackRun.id,
			questionId: question.id,
			slotId: null,
			optionId: options[1].id
		})
		.run();
}

/**
 * A rich walked-through database: two Tours with populated content and Sides,
 * Accounts, invite attempts, Field States across both Tours, Quizzes with blind
 * and feedback progress, and Admin-touched flags on both Tours and the Quiz.
 */
function provisionRichState(cwd: string, file: string): void {
	provisionWalkedState(cwd, file);
	const { db, close } = openDatabase(file);
	try {
		db.update(tours).set({ adminTouched: true }).where(eq(tours.alias, 'HARTCO-2026')).run();
		persistContent({
			db,
			content: parseContent(`
tour_alias: TOUR-B
name: Beta Tour
sections:
  - number: 1
    name: Beta Waterfront
    topics:
      - name: Beta Pier
        side: right
        milestones:
          - name: Overview
            fields:
              what:
                text: A fictional second-Tour pier.
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`)
		});

		const tourB = db.select().from(tours).where(eq(tours.alias, 'TOUR-B')).get()!;
		db.update(tours).set({ adminTouched: true }).where(eq(tours.id, tourB.id)).run();
		const topicB = db
			.select()
			.from(topics)
			.where(eq(topics.tourId, tourB.id))
			.orderBy(topics.position)
			.get()!;
		const learner = db.select().from(accounts).where(eq(accounts.telegramId, 9100)).get()!;
		writeMilestoneFieldStates(db, {
			accountId: learner.id,
			milestoneId: firstMilestoneOf(db, topicB.id).id,
			gradedAt: 3,
			states: { what: 'learned' }
		});
		addQuizProgress(db, learner.id);
	} finally {
		close();
	}
}

describe('tour:progress:reset scripts', () => {
	it('are exposed at the root and in the API package', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = JSON.parse(readFileSync(path, 'utf8')) as {
				scripts: Record<string, string>;
			};
			expect(scripts['tour:progress:reset']).toBeTypeOf('string');
		}
	});
});

describe('tour:progress:reset argument contract', () => {
	it('--help prints usage and exits zero', () => {
		const { status, stdout } = runReset(tempDir(), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toContain('Usage: pnpm tour:progress:reset --dev|--prod');
	});

	it('rejects missing, doubled, conflicting, unknown and Tour arguments without changing anything', () => {
		const cwd = tempDir();
		provisionRichState(cwd, devFile(cwd));
		const before = snapshotOf(devFile(cwd));

		const noInstance = runReset(cwd, []);
		expect(noInstance.status).toBe(1);
		expect(noInstance.stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(noInstance.stderr).toContain('Usage: pnpm tour:progress:reset');

		for (const args of [['--dev', '--dev'], ['--prod', '--prod'], ['--dev', '--prod']]) {
			const doubled = runReset(cwd, args);
			expect(doubled.status).toBe(1);
			expect(doubled.stderr).toMatch(/exactly one of --dev or --prod/);
			expect(doubled.stderr).toContain('Usage: pnpm tour:progress:reset');
		}

		const unknown = runReset(cwd, ['--dev', '--staging']);
		expect(unknown.status).toBe(1);
		expect(unknown.stderr).toMatch(/Unknown argument: --staging/);

		const tourFlag = runReset(cwd, ['--dev', '--tour', 'HARTCO-2026']);
		expect(tourFlag.status).toBe(1);
		expect(tourFlag.stderr).toMatch(/Unknown argument: --tour/);

		const tourArgument = runReset(cwd, ['--dev', 'HARTCO-2026']);
		expect(tourArgument.status).toBe(1);
		expect(tourArgument.stderr).toContain('HARTCO-2026');
		expect(tourArgument.stderr).toContain('Usage: pnpm tour:progress:reset');

		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('rejects invalid arguments on a fresh directory without creating a database', () => {
		const cwd = tempDir();

		for (const args of [[], ['--dev', '--dev'], ['--staging'], ['--dev', 'HARTCO-2026']]) {
			expect(runReset(cwd, args).status).toBe(1);
		}

		expect(existsSync(devFile(cwd))).toBe(false);
		expect(existsSync(prodFile(cwd))).toBe(false);
	});

	it('fails nonzero without creating or migrating a database when the instance is missing or uninitialized', () => {
		const cwd = tempDir();

		const missing = runReset(cwd, ['--dev']);
		expect(missing.status).toBe(1);
		expect(missing.stderr).toMatch(/db:init/);
		expect(existsSync(devFile(cwd))).toBe(false);

		const file = devFile(cwd);
		mkdirSync(join(cwd, 'data'), { recursive: true });
		writeFileSync(file, '');
		const uninitialized = runReset(cwd, ['--dev']);
		expect(uninitialized.status).toBe(1);
		expect(uninitialized.stderr).toMatch(/not initialized/);
		expect(uninitialized.stderr).toMatch(/db:init/);
		expect(readFileSync(file, 'utf8')).toBe('');
	});
});

describe('tour:progress:reset on dev', () => {
	it('deletes every Field State without prompting and preserves every other row', () => {
		const cwd = tempDir();
		provisionRichState(cwd, devFile(cwd));
		const before = snapshotOf(devFile(cwd));
		expect(before.states).toHaveLength(5);
		expect(before.tours.some((tour) => tour.adminTouched)).toBe(true);
		expect(before.quizzes.some((quiz) => quiz.adminTouched)).toBe(true);
		expect(before.feedbackReplies).toHaveLength(1);

		const { status, stdout } = runReset(cwd, ['--dev'], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).toMatch(
			/Deleted 5 Field States from the dev database \(3 learned, 2 unlearned\)/
		);
		expect(stdout).not.toContain('Type "prod" to proceed');
		expect(stdout).not.toMatch(/Field States to destroy/);

		const after = snapshotOf(devFile(cwd));
		expect(after).toEqual({ ...before, states: [] });
	});

	it('succeeds with zero Field States', () => {
		const cwd = tempDir();
		provisionRichState(cwd, devFile(cwd));
		expect(runReset(cwd, ['--dev']).status).toBe(0);
		const before = snapshotOf(devFile(cwd));

		const { status } = runReset(cwd, ['--dev']);

		expect(status).toBe(0);
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});
});

describe('tour:progress:reset on prod', () => {
	it('prints exact destruction counts and proceeds after typing prod', async () => {
		const cwd = tempDir();
		provisionRichState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stdout } = await runResetTty(cwd, ['--prod'], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Field States.*5 \(3 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/Affected Accounts: 2/);
		expect(stdout).toMatch(/Affected Tours: 2/);
		expect(stdout).toContain('Type "prod" to proceed');

		const after = snapshotOf(prodFile(cwd));
		expect(after).toEqual({ ...before, states: [] });
	});

	it('a wrong answer aborts nonzero with nothing changed', async () => {
		const cwd = tempDir();
		provisionRichState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stdout, stderr } = await runResetTty(cwd, ['--prod'], {
			stdin: 'yes\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Field States.*5 \(3 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/Affected Accounts: 2/);
		expect(stdout).toMatch(/Affected Tours: 2/);
		expect(stdout).toContain('Type "prod" to proceed');
		expect(`${stdout}${stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('non-interactive input aborts nonzero with nothing changed even when it contains prod', () => {
		const cwd = tempDir();
		provisionRichState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stdout, stderr } = runReset(cwd, ['--prod'], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Field States.*5 \(3 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/interactive terminal/i);
		expect(stderr).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('EOF on stdin aborts nonzero with nothing changed', () => {
		const cwd = tempDir();
		provisionRichState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stderr } = runReset(cwd, ['--prod'], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stderr).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('EOF in an interactive terminal aborts nonzero with nothing changed', async () => {
		const cwd = tempDir();
		provisionRichState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));

		const { status, stdout, stderr } = await runResetTty(cwd, ['--prod'], {
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Field States.*5 \(3 learned, 2 unlearned\)/);
		expect(stdout).toContain('Type "prod" to proceed');
		expect(`${stdout}${stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});
});
