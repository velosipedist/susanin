import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import type { Group } from '@susanin/shared';
import { openDatabase, type SusaninDatabase } from '../src/db';
import { ensureGroups } from '../src/db/groups';
import {
	accounts,
	fieldStates,
	groupSections,
	groups,
	inviteAttempts,
	sections,
	topicFields,
	topics
} from '../src/db/schema';
import { parseContent } from '../src/import/content';
import { importContent } from '../src/import/import-content';
import { INSTANCE_ENV } from '../src/instance';
import { writeTopicFieldStates } from '../src/store/field-states';

const require = createRequire(import.meta.url);
const TSX_LOADER = pathToFileURL(require.resolve('tsx')).href;

export const FIXTURE = fileURLToPath(new URL('./fixtures/content.yaml', import.meta.url));
export const fixtureText = readFileSync(FIXTURE, 'utf8');

export function tempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

export type RunResult = { status: number | null; stdout: string; stderr: string };

/** Runs a CLI entry point as a real subprocess in an isolated working directory. */
export function runCli(
	cliPath: string,
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
): RunResult {
	const env = { ...process.env };
	delete env[INSTANCE_ENV];
	delete env.DATABASE_FILE;
	const result = spawnSync(process.execPath, ['--import', TSX_LOADER, cliPath, ...args], {
		cwd,
		encoding: 'utf8',
		input: options.stdin ?? '',
		timeout: 20_000,
		env: { ...env, ...options.env }
	});
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs a CLI entry point as a real subprocess without blocking the test's event
 * loop, so an in-process fake server (e.g. DeepSeek on loopback) can answer the
 * child's requests while it runs. spawnSync would freeze the loop and starve the
 * server. Same isolated working directory and controlled env as runCli.
 */
export function runCliAsync(
	cliPath: string,
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}
): Promise<RunResult> {
	const env = { ...process.env };
	delete env[INSTANCE_ENV];
	delete env.DATABASE_FILE;
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ['--import', TSX_LOADER, cliPath, ...args], {
			cwd,
			env: { ...env, ...options.env },
			stdio: ['pipe', 'pipe', 'pipe']
		});
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs ?? 20_000);
		child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
		child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
		child.on('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({ status: code, stdout, stderr });
		});
		if (options.stdin) child.stdin.write(options.stdin);
		child.stdin.end();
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
 * Provisions a fresh database the way db:reset does: ensure the five Groups,
 * then import the committed YAML fixture through the real import path.
 */
export function provisionFixtureContent(db: SusaninDatabase): void {
	ensureGroups(db);
	importContent({ db, content: parseContent(fixtureText), resetProgress: false });
}

/** Provisions Groups plus the committed fixture through the real import path. */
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
		attempts: db.select().from(inviteAttempts).all()
	};
}

/** Snapshots a database file, opening and closing it just for the read. */
export function snapshotOf(file: string) {
	const { db, close } = openDatabase(file);
	const rows = snapshot(db);
	close();
	return rows;
}
