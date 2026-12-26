import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db';
import {
	devFile,
	FIXTURE,
	provisionSchema,
	runCli,
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';

const INIT = fileURLToPath(new URL('../src/init/cli.ts', import.meta.url));
const PERSIST = fileURLToPath(new URL('../src/persist/cli.ts', import.meta.url));

function tempDir(): string {
	return makeTempDir('susanin-pipeline-');
}

describe('the installation pipeline checklist', () => {
	it('db:init marks its step complete and names tour:persist next with Content YAML validation', () => {
		const cwd = tempDir();

		const { status, stdout } = runCli(INIT, cwd, ['--dev']);

		expect(status).toBe(0);
		expect(stdout).toContain('Tour installation checklist:');
		expect(stdout).toMatch(/\[x\] 1\. pnpm db:init/);
		expect(stdout).toContain('pnpm tour:persist --dev|--prod --file <yaml>');
		expect(stdout).toContain('docs/content-format.md');
		expect(stdout).toContain('Next: pnpm tour:persist --dev|--prod --file <yaml>');
		expect(stdout).not.toMatch(/tour:parse/);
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
		expect(stderr).not.toMatch(/tour:parse/);
		expect(existsSync(devFile(cwd))).toBe(false);
		expect(readFileSync(content, 'utf8')).toBe(before);
	});

	it('tour:persist succeeds on a migrated schema with no seed rows', () => {
		const cwd = tempDir();
		const { close } = openDatabase(devFile(cwd));
		close();

		const { status, stdout } = runCli(PERSIST, cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(0);
		expect(stdout).toContain('Tour installation checklist:');
		expect(stdout).toContain('Persisted 5 sections, 8 topics and 9 milestones.');
		expect(stdout).not.toMatch(/tour:parse/);
	});

	it('tour:persist marks a missing or invalid Content file and points at Content YAML validation', () => {
		for (const [label, contentText] of [
			['missing', null],
			['invalid', 'sections:\n  - number: 1\n    name: One\n  - number: 1\n    name: Two\n']
		] as const) {
			const cwd = tempDir();
			provisionSchema(cwd);
			const before = snapshotOf(devFile(cwd));
			const content = join(cwd, 'content.yaml');
			if (contentText !== null) writeFileSync(content, contentText);

			const { status, stderr } = runCli(PERSIST, cwd, ['--dev', '--file', content]);

			expect(status, label).toBe(1);
			expect(stderr).toContain('Tour installation checklist:');
			expect(stderr).toMatch(/\[x\] 1\. pnpm db:init/);
			expect(stderr).toContain('docs/content-format.md');
			expect(stderr).toContain(`pnpm tour:persist --dev --file ${content}`);
			expect(stderr).not.toMatch(/tour:parse/);
			expect(snapshotOf(devFile(cwd)), label).toEqual(before);
		}
	});

	it('tour:persist marks the direct prerequisites and its completed step on success', () => {
		const cwd = tempDir();
		provisionSchema(cwd);

		const { status, stdout } = runCli(PERSIST, cwd, ['--dev', '--file', FIXTURE]);

		expect(status).toBe(0);
		expect(stdout).toContain('Tour installation checklist:');
		expect(stdout).toMatch(/\[x\] 1\. pnpm db:init/);
		expect(stdout).toMatch(/\[x\] 2\. pnpm tour:persist/);
		expect(stdout).toContain('docs/content-format.md');
		expect(stdout).not.toMatch(/tour:parse/);
	});
});
