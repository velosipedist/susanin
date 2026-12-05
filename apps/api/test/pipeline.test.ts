import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db';
import {
	devFile,
	FIXTURE,
	provisionGroups,
	runCli,
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';

const INIT = fileURLToPath(new URL('../src/init/cli.ts', import.meta.url));
const SIDES = fileURLToPath(new URL('../src/sides/cli.ts', import.meta.url));
const TOPICS = fileURLToPath(new URL('../src/topics/cli.ts', import.meta.url));
const PERSIST = fileURLToPath(new URL('../src/persist/cli.ts', import.meta.url));
const SYLLABUS = fileURLToPath(new URL('./fixtures/pdf/syllabus-forged.pdf', import.meta.url));
const BRIEF = fileURLToPath(new URL('./fixtures/pdf/brief-sample.pdf', import.meta.url));

function tempDir(): string {
	return makeTempDir('susanin-pipeline-');
}

describe('the four-step pipeline checklist', () => {
	it('db:init marks its step complete and names tour:parse:sides next', () => {
		const cwd = tempDir();

		const { status, stdout } = runCli(INIT, cwd, ['--dev']);

		expect(status).toBe(0);
		expect(stdout).toContain('Tour installation checklist:');
		expect(stdout).toMatch(/\[x\] 1\. pnpm db:init/);
		expect(stdout).toContain('pnpm tour:parse:sides --syllabus <pdf> --out <json>');
		expect(stdout).toContain('pnpm tour:parse:topics --brief <pdf> --sides <json> --out <yaml>');
		expect(stdout).toContain('pnpm tour:persist --dev|--prod --file <yaml>');
		expect(stdout).toContain('Next: pnpm tour:parse:sides');
	});

	it('tour:parse:sides marks its step complete and names tour:parse:topics next', () => {
		const cwd = tempDir();
		const out = join(cwd, 'sides.json');

		const { status, stdout } = runCli(SIDES, cwd, ['--syllabus', SYLLABUS, '--out', out]);

		expect(status).toBe(0);
		expect(stdout).toContain('Tour installation checklist:');
		expect(stdout).toMatch(/\[x\] 2\. pnpm tour:parse:sides/);
		expect(stdout).toContain('Next: pnpm tour:parse:topics');
	});

	it('tour:parse:topics marks a missing or invalid Sides cache and writes nothing', () => {
		for (const [label, cacheText] of [
			['missing', null],
			['invalid', 'this is not json']
		] as const) {
			const cwd = tempDir();
			const cache = join(cwd, 'sides.json');
			if (cacheText !== null) writeFileSync(cache, cacheText);
			const out = join(cwd, 'content.yaml');

			const { status, stderr } = runCli(TOPICS, cwd, [
				'--brief',
				BRIEF,
				'--sides',
				cache,
				'--out',
				out
			]);

			expect(status, label).toBe(1);
			expect(stderr).toContain('Tour installation checklist:');
			expect(stderr).toMatch(/\[!\] 2\. pnpm tour:parse:sides/);
			expect(stderr).toContain('(missing:');
			expect(stderr).toContain('Run pnpm tour:parse:sides');
			expect(existsSync(out), label).toBe(false);
			expect(existsSync(devFile(cwd)), label).toBe(false);
		}
	});

	it('tour:persist against an uninitialized database marks db:init and writes nothing', () => {
		const cwd = tempDir();
		const content = join(cwd, 'content.yaml');
		writeFileSync(content, readFileSync(FIXTURE, 'utf8'));
		const before = readFileSync(content, 'utf8');

		const { status, stderr } = runCli(PERSIST, cwd, ['--dev', '--file', content]);

		expect(status).toBe(1);
		expect(stderr).toContain('Tour installation checklist:');
		expect(stderr).toMatch(/\[!\] 1\. pnpm db:init/);
		expect(stderr).toContain('Run pnpm db:init --dev first.');
		expect(existsSync(devFile(cwd))).toBe(false);
		expect(readFileSync(content, 'utf8')).toBe(before);
	});

	it('tour:persist with missing Groups marks db:init and leaves the database untouched', () => {
		const cwd = tempDir();
		const { close } = openDatabase(devFile(cwd));
		close();
		const before = snapshotOf(devFile(cwd));

		const { status, stderr } = runCli(PERSIST, cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(1);
		expect(stderr).toContain('Tour installation checklist:');
		expect(stderr).toMatch(/\[!\] 1\. pnpm db:init/);
		expect(stderr).toContain('Groups A, B, C, D, E are missing');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('tour:persist marks a missing or invalid Content file and leaves the database untouched', () => {
		for (const [label, contentText] of [
			['missing', null],
			['invalid', 'sections:\n  - number: 1\n    name: One\n  - number: 1\n    name: Two\n']
		] as const) {
			const cwd = tempDir();
			provisionGroups(cwd);
			const before = snapshotOf(devFile(cwd));
			const content = join(cwd, 'content.yaml');
			if (contentText !== null) writeFileSync(content, contentText);

			const { status, stderr } = runCli(PERSIST, cwd, ['--dev', '--file', content]);

			expect(status, label).toBe(1);
			expect(stderr).toContain('Tour installation checklist:');
			expect(stderr).toMatch(/\[!\] 3\. pnpm tour:parse:topics/);
			expect(stderr).toContain('(missing:');
			expect(stderr).toContain('Run pnpm tour:parse:topics');
			expect(snapshotOf(devFile(cwd)), label).toEqual(before);
		}
	});

	it('tour:persist marks the direct prerequisites and its completed step on success', () => {
		const cwd = tempDir();
		provisionGroups(cwd);

		const { status, stdout } = runCli(PERSIST, cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(0);
		expect(stdout).toContain('Tour installation checklist:');
		expect(stdout).toMatch(/\[x\] 1\. pnpm db:init/);
		expect(stdout).toMatch(/\[x\] 3\. pnpm tour:parse:topics/);
		expect(stdout).toMatch(/\[x\] 4\. pnpm tour:persist/);
	});
});
