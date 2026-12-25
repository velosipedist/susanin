import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { openDatabase, type SusaninDatabase } from '../src/db';
import {
	accounts,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRunQuestions,
	feedbackRuns,
	fieldStates,
	inviteAttempts,
	milestoneFields,
	milestones,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes,
	sections,
	topics,
	tours
} from '../src/db/schema';
import { parseContent } from '../src/content';
import { INSTANCE_ENV } from '../src/instance';
import { persistContent } from '../src/persist/persist';
import { writeMilestoneFieldStates } from '../src/store/field-states';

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

/** Creates the instance database with the migrated schema and no seed rows. */
export function provisionSchema(cwd: string, file: string = devFile(cwd)): void {
	const { close } = openDatabase(file);
	close();
}

/** Persists the committed YAML fixture through the real write path. */
export function provisionFixtureContent(db: SusaninDatabase): void {
	persistContent({ db, content: parseContent(fixtureText) });
}

/** Provisions the migrated schema and the committed fixture. */
export function provisionFixture(cwd: string, file: string = devFile(cwd)): void {
	const { db, close } = openDatabase(file);
	provisionFixtureContent(db);
	close();
}

/** Returns the id of the first stored Tour, for tests inserting raw content rows. */
export function firstTourId(db: SusaninDatabase): number {
	const tour = db.select({ id: tours.id }).from(tours).orderBy(tours.id).get();
	if (!tour) throw new Error('No Tour exists.');
	return tour.id;
}

/** Finds the first ordered Milestone of one stored Topic. */
export function firstMilestoneOf(db: SusaninDatabase, topicId: number) {
	const milestone = db
		.select()
		.from(milestones)
		.where(eq(milestones.topicId, topicId))
		.orderBy(milestones.position)
		.get();
	if (!milestone) throw new Error(`No Milestone exists for Topic ${topicId}.`);
	return milestone;
}

/** Adds one onboarded account and grades its first topic's what/when fields. */
export function addLearnerWithStates(
	db: SusaninDatabase,
	input: { telegramId: number; learned: boolean }
): void {
	const account = db
		.insert(accounts)
		.values({
			telegramId: input.telegramId,
			displayName: `Learner ${input.telegramId}`,
			createdAt: 1
		})
		.returning({ id: accounts.id })
		.get();
	const topic = db
		.select()
		.from(topics)
		.where(and(eq(topics.tourId, firstTourId(db)), eq(topics.sectionNumber, 1)))
		.get();
	if (!account || !topic) throw new Error('Fixture content is missing.');
	const milestone = firstMilestoneOf(db, topic.id);
	const verdict = input.learned ? 'learned' : 'unlearned';
	writeMilestoneFieldStates(db, {
		accountId: account.id,
		milestoneId: milestone.id,
		gradedAt: 2,
		states: { what: verdict, when: verdict }
	});
}

/**
 * A walked-through database: two learners with verdicts, an admin, another
 * account, and a failed invite attempt.
 */
export function provisionWalkedState(cwd: string, file: string = devFile(cwd)): void {
	provisionFixture(cwd, file);
	const { db, close } = openDatabase(file);
	addLearnerWithStates(db, { telegramId: 9100, learned: true });
	addLearnerWithStates(db, { telegramId: 9200, learned: false });
	db.insert(accounts)
		.values({ telegramId: 9300, displayName: 'Admin', isAdmin: true, createdAt: 1 })
		.run();
	db.insert(accounts)
		.values({ telegramId: 9400, displayName: 'Another account', createdAt: 1 })
		.run();
	db.insert(inviteAttempts).values({ telegramId: 9500, attemptedAt: 1 }).run();
	close();
}

/** Names every user table in the database, excluding SQLite's internal tables. */
export function tableNames(db: SusaninDatabase): string[] {
	return db
		.all<{ name: string }>(
			sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
		)
		.map((row) => row.name);
}

/** Column names of one table in stored order. */
export function columnNames(db: SusaninDatabase, table: string): string[] {
	return db
		.all<{ name: string }>(sql`PRAGMA table_info(${sql.identifier(table)})`)
		.map((column) => column.name);
}

/** Asserts the database has the migrated schema with no content, identity or dropped tables. */
export function expectEmptySchema(db: SusaninDatabase): void {
	const tables = tableNames(db);
	expect(tables).toContain('__drizzle_migrations');
	expect(tables).not.toContain('groups');
	expect(tables).not.toContain('group_sections');

	for (const table of tables) {
		if (table === '__drizzle_migrations') continue;
		const row = db.get<{ count: number }>(
			sql`SELECT count(*) AS count FROM ${sql.identifier(table)}`
		);
		expect(row?.count, `${table} should be empty`).toBe(0);
	}

	expect(columnNames(db, 'accounts')).not.toContain('group_name');
}

/** Every content and identity row, for asserting a database is untouched. */
export function snapshot(db: SusaninDatabase) {
	return {
		tours: db.select().from(tours).orderBy(tours.id).all(),
		sections: db
			.select()
			.from(sections)
			.orderBy(sections.tourId, sections.number)
			.all(),
		topics: db.select().from(topics).orderBy(topics.id).all(),
		milestones: db.select().from(milestones).orderBy(milestones.id).all(),
		fields: db
			.select()
			.from(milestoneFields)
			.orderBy(milestoneFields.milestoneId, milestoneFields.key)
			.all(),
		states: db.select().from(fieldStates).all(),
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
