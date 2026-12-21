import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { GROUPS, type Group } from '@susanin/shared';
import { openDatabase, type SusaninDatabase } from '../src/db';
import { ensureGroups } from '../src/db/groups';
import {
	accounts,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRunQuestions,
	feedbackRuns,
	fieldStates,
	groupSections,
	groups,
	inviteAttempts,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes,
	sections,
	topicFields,
	topics
} from '../src/db/schema';
import { parseContent } from '../src/content';
import { INSTANCE_ENV } from '../src/instance';
import { persistContent } from '../src/persist/persist';
import { writeTopicFieldStates } from '../src/store/field-states';

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve('tsx')).href;

export const FIXTURE = fileURLToPath(new URL('./fixtures/content.yaml', import.meta.url));
export const fixtureText = readFileSync(FIXTURE, 'utf8');

export function tempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

export type RunResult = { status: number | null; stdout: string; stderr: string };

/**
 * The inherited environment with the instance variables cleared, so a test
 * controls the instance explicitly; explicit overrides are applied last and win.
 */
function cliEnvironment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	const env = { ...process.env };
	delete env[INSTANCE_ENV];
	delete env.DATABASE_FILE;
	return { ...env, ...overrides };
}

/** Runs a CLI entry point as a real subprocess in an isolated working directory. */
export function runCli(
	cliPath: string,
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
): RunResult {
	const result = spawnSync(process.execPath, ['--import', TSX_LOADER, cliPath, ...args], {
		cwd,
		encoding: 'utf8',
		input: options.stdin ?? '',
		timeout: 20_000,
		env: cliEnvironment(options.env)
	});
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs a CLI entry point as a real subprocess without blocking the test's event
 * loop, so an in-process fake server (e.g. DeepSeek on loopback) can answer the
 * child's requests while it runs. spawnSync would freeze the loop and starve the
 * server. Same isolated working directory and controlled env as runCli.
 *
 * With tty: true the child runs under a real pseudo-terminal (script(1)), so
 * interactive branches that require process.stdin.isTTY can be driven. An answer
 * is written to stdin and the pipe is closed a short moment later: script(1)
 * discards a pending line if its input EOFs in the same tick, but a delivered
 * line survives in the pty buffer even if the child reads it late. Without an
 * answer the pipe EOFs at once, which the child reads as EOF on the prompt.
 */
export function runCliAsync(
	cliPath: string,
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; tty?: boolean } = {}
): Promise<RunResult> {
	const childEnv = cliEnvironment(options.env);
	return new Promise((resolve, reject) => {
		const command = [process.execPath, '--import', TSX_LOADER, cliPath, ...args];
		const child = options.tty
			? spawnTty(command, cwd, childEnv)
			: spawn(command[0], command.slice(1), {
					cwd,
					env: childEnv,
					stdio: ['pipe', 'pipe', 'pipe']
				});
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs ?? 20_000);
		let answerTimer: NodeJS.Timeout | null = null;
		child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
		child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
		child.on('error', (error) => {
			clearTimeout(timer);
			if (answerTimer) clearTimeout(answerTimer);
			reject(error);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			if (answerTimer) clearTimeout(answerTimer);
			if (!child.stdin.destroyed) child.stdin.end();
			resolve({ status: code, stdout, stderr });
		});
		if (options.stdin) {
			child.stdin.write(options.stdin);
			if (options.tty) {
				// Let the answer reach the pty before EOF, then close so the cat
				// bridge exits and sh reaps script's status instead of hanging.
				answerTimer = setTimeout(() => {
					if (!child.stdin.destroyed) child.stdin.end();
				}, TTY_ANSWER_DELAY_MS);
			} else {
				child.stdin.end();
			}
		} else {
			child.stdin.end();
		}
	});
}

/** Grace period for a TTY answer to reach the pty before stdin EOFs. */
const TTY_ANSWER_DELAY_MS = 150;

/**
 * Spawns the command under a pseudo-terminal so the child's stdin is a real TTY.
 * Node's 'pipe' stdio is a socketpair on macOS, which script(1) rejects with
 * "tcgetattr/ioctl: Operation not supported on socket"; a cat bridge fed through
 * sh gives script a real pipe instead. "$@" passes the command without quoting
 * on macOS; util-linux needs -c with a quoted command and -e for the exit status.
 */
function spawnTty(command: string[], cwd: string, env: NodeJS.ProcessEnv) {
	if (process.platform === 'darwin') {
		return spawn('/bin/sh', ['-c', 'cat | script -q /dev/null "$@"', 'sh', ...command], {
			cwd,
			env,
			stdio: ['pipe', 'pipe', 'pipe']
		});
	}
	const quoted = command.map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ');
	return spawn('/bin/sh', ['-c', `cat | script -q -e -c ${quoted} /dev/null`], {
		cwd,
		env,
		stdio: ['pipe', 'pipe', 'pipe']
	});
}

export function devFile(cwd: string): string {
	return join(cwd, 'data', 'susanin-dev.db');
}

export function prodFile(cwd: string): string {
	return join(cwd, 'prod.db');
}

export function prodEnv(cwd: string): NodeJS.ProcessEnv {
	return { DATABASE_FILE: prodFile(cwd) };
}

/** Creates the instance database with the five Groups but no content. */
export function provisionGroups(cwd: string, file: string = devFile(cwd)): void {
	const { db, close } = openDatabase(file);
	ensureGroups(db);
	close();
}

/**
 * Seeds the obsolete fixture Group→Section map directly for specs that still
 * exercise Group behavior; Content persistence itself no longer assigns Groups.
 */
export function seedFixtureGroupAssignments(db: SusaninDatabase): void {
	const assignments: ReadonlyArray<{ groupName: Group; sectionNumber: number }> = [
		{ groupName: 'A', sectionNumber: 1 },
		{ groupName: 'B', sectionNumber: 2 },
		{ groupName: 'C', sectionNumber: 3 },
		{ groupName: 'D', sectionNumber: 4 },
		{ groupName: 'E', sectionNumber: 5 }
	];
	for (const assignment of assignments) {
		db.insert(groupSections).values(assignment).onConflictDoNothing().run();
	}
}

/**
 * Provisions a fresh database: ensure the five Groups, persist the committed
 * YAML fixture through the real write path, then seed the legacy test-only
 * Group→Section fixture map.
 */
export function provisionFixtureContent(db: SusaninDatabase): void {
	ensureGroups(db);
	persistContent({ db, content: parseContent(fixtureText) });
	seedFixtureGroupAssignments(db);
}

/** Provisions Groups, the committed fixture and the test-only Group assignments. */
export function provisionFixture(cwd: string, file: string = devFile(cwd)): void {
	const { db, close } = openDatabase(file);
	provisionFixtureContent(db);
	close();
}

/** Adds one onboarded account and grades its first topic's what/when fields. */
export function addLearnerWithStates(
	db: SusaninDatabase,
	input: { telegramId: number; group: Group; learned: boolean }
): void {
	const account = db
		.insert(accounts)
		.values({
			telegramId: input.telegramId,
			displayName: `Learner ${input.telegramId}`,
			groupName: input.group,
			createdAt: 1
		})
		.returning({ id: accounts.id })
		.get();
	const topic = db.select().from(topics).where(eq(topics.sectionNumber, 1)).get();
	if (!account || !topic) throw new Error('Fixture content is missing.');
	const verdict = input.learned ? 'learned' : 'unlearned';
	writeTopicFieldStates(db, {
		accountId: account.id,
		topicId: topic.id,
		gradedAt: 2,
		states: { what: verdict, when: verdict }
	});
}

/**
 * A walked-through database: two learners with verdicts, one grouped admin, one
 * account still choosing its group, and a failed invite attempt.
 */
export function provisionWalkedState(cwd: string, file: string = devFile(cwd)): void {
	provisionFixture(cwd, file);
	const { db, close } = openDatabase(file);
	addLearnerWithStates(db, { telegramId: 9100, group: 'A', learned: true });
	addLearnerWithStates(db, { telegramId: 9200, group: 'B', learned: false });
	db.insert(accounts)
		.values({ telegramId: 9300, displayName: 'Admin', groupName: 'C', isAdmin: true, createdAt: 1 })
		.run();
	db.insert(accounts)
		.values({ telegramId: 9400, displayName: 'Awaiting group', groupName: null, createdAt: 1 })
		.run();
	db.insert(inviteAttempts).values({ telegramId: 9500, attemptedAt: 1 }).run();
	close();
}

/** Asserts the database holds exactly the five Groups and no content or identity rows. */
export function expectGroupsOnly(db: SusaninDatabase): void {
	expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(
		GROUPS.map((name) => ({ name }))
	);
	expect(db.select().from(accounts).all()).toEqual([]);
	expect(db.select().from(fieldStates).all()).toEqual([]);
	expect(db.select().from(inviteAttempts).all()).toEqual([]);
	expect(db.select().from(sections).all()).toEqual([]);
	expect(db.select().from(topics).all()).toEqual([]);
	expect(db.select().from(topicFields).all()).toEqual([]);
	expect(db.select().from(groupSections).all()).toEqual([]);
	expect(db.select().from(quizzes).all()).toEqual([]);
	expect(db.select().from(quizQuestions).all()).toEqual([]);
	expect(db.select().from(quizSlots).all()).toEqual([]);
	expect(db.select().from(quizOptions).all()).toEqual([]);
	expect(db.select().from(blindRuns).all()).toEqual([]);
	expect(db.select().from(blindReplyChoices).all()).toEqual([]);
	expect(db.select().from(feedbackRuns).all()).toEqual([]);
	expect(db.select().from(feedbackRunQuestions).all()).toEqual([]);
	expect(db.select().from(feedbackReplyChoices).all()).toEqual([]);
}

/** Every content and identity row, for asserting a database is untouched. */
export function snapshot(db: SusaninDatabase) {
	return {
		groups: db.select().from(groups).orderBy(groups.name).all(),
		sections: db.select().from(sections).orderBy(sections.number).all(),
		topics: db.select().from(topics).orderBy(topics.id).all(),
		fields: db.select().from(topicFields).orderBy(topicFields.topicId, topicFields.key).all(),
		states: db.select().from(fieldStates).all(),
		assignments: db.select().from(groupSections).all(),
		accounts: db.select().from(accounts).all(),
		attempts: db.select().from(inviteAttempts).all(),
		quizzes: db.select().from(quizzes).orderBy(quizzes.id).all(),
		quizQuestions: db.select().from(quizQuestions).orderBy(quizQuestions.id).all(),
		quizSlots: db.select().from(quizSlots).orderBy(quizSlots.id).all(),
		quizOptions: db.select().from(quizOptions).orderBy(quizOptions.id).all(),
		blindRuns: db.select().from(blindRuns).orderBy(blindRuns.id).all(),
		blindReplies: db.select().from(blindReplyChoices).orderBy(blindReplyChoices.id).all(),
		feedbackRuns: db.select().from(feedbackRuns).orderBy(feedbackRuns.id).all(),
		feedbackQuestions: db
			.select()
			.from(feedbackRunQuestions)
			.orderBy(feedbackRunQuestions.runId, feedbackRunQuestions.questionId)
			.all(),
		feedbackReplies: db
			.select()
			.from(feedbackReplyChoices)
			.orderBy(feedbackReplyChoices.id)
			.all()
	};
}

/** Snapshots a database file, opening and closing it just for the read. */
export function snapshotOf(file: string) {
	const { db, close } = openDatabase(file);
	const rows = snapshot(db);
	close();
	return rows;
}
