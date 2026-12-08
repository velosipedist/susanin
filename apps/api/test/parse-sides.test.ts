import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli, tempDir } from './cli-helpers';

const CLI = fileURLToPath(new URL('../src/sides/cli.ts', import.meta.url));
const SYLLABUS = fileURLToPath(new URL('./fixtures/pdf/syllabus-forged.pdf', import.meta.url));
const EXPECTED_CACHE = {
	'1.sample ferry pier': 'left',
	'1.Fictional Clock Towers': 'supplementary',
	'2.Made-up Market': 'right'
};

describe('tour:parse:sides at the CLI process boundary', () => {
	it('--help prints usage and exits zero', () => {
		const { status, stdout } = runCli(CLI, tempDir('susanin-parse-sides-'), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toContain(
			'Usage: pnpm tour:parse:sides --syllabus <pdf> --out <json> [--force]'
		);
	});

	it('writes the flat Sides cache and never opens a database', () => {
		const cwd = tempDir('susanin-parse-sides-');
		const out = join(cwd, 'sides', 'syllabus-cache.json');
		const databaseFile = join(cwd, 'prod.db');

		const { status } = runCli(CLI, cwd, ['--syllabus', SYLLABUS, '--out', out], {
			env: { DATABASE_FILE: databaseFile }
		});

		expect(status).toBe(0);
		expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(EXPECTED_CACHE);
		expect(existsSync(databaseFile)).toBe(false);
		expect(existsSync(join(cwd, 'data', 'susanin-dev.db'))).toBe(false);
	});

	it('requires a Syllabus PDF path and an output path', () => {
		const cwd = tempDir('susanin-parse-sides-');
		const out = join(cwd, 'syllabus-cache.json');

		const missingSyllabus = runCli(CLI, cwd, ['--out', out]);
		expect(missingSyllabus.status).toBe(1);
		expect(missingSyllabus.stderr).toContain('A Syllabus PDF path is required.');
		expect(missingSyllabus.stderr).toContain('Usage: pnpm tour:parse:sides');

		const missingOut = runCli(CLI, cwd, ['--syllabus', SYLLABUS]);
		expect(missingOut.status).toBe(1);
		expect(missingOut.stderr).toContain('An output path is required.');
	});

	it('rejects an unknown argument with usage', () => {
		const { status, stderr } = runCli(CLI, tempDir('susanin-parse-sides-'), ['--bogus']);

		expect(status).toBe(1);
		expect(stderr).toContain('Unknown argument: --bogus');
		expect(stderr).toContain('Usage: pnpm tour:parse:sides');
	});

	it('refuses to overwrite an existing cache without --force', () => {
		const cwd = tempDir('susanin-parse-sides-');
		const out = join(cwd, 'syllabus-cache.json');
		const seeded = '{"1.Sample Ferry Pier":"right"}\n';
		writeFileSync(out, seeded);

		const { status, stderr } = runCli(CLI, cwd, ['--syllabus', SYLLABUS, '--out', out]);

		expect(status).toBe(1);
		expect(stderr).toContain(`The Sides cache already exists at ${out}`);
		expect(stderr).toContain('--force');
		expect(readFileSync(out, 'utf8')).toBe(seeded);
	});

	it('rewrites an existing cache with --force', () => {
		const cwd = tempDir('susanin-parse-sides-');
		const out = join(cwd, 'syllabus-cache.json');
		writeFileSync(out, '{"stale.key":"left"}\n');

		const { status } = runCli(CLI, cwd, ['--syllabus', SYLLABUS, '--out', out, '--force']);

		expect(status).toBe(0);
		expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(EXPECTED_CACHE);
	});

	it('fails on a missing Syllabus PDF without writing the cache', () => {
		const cwd = tempDir('susanin-parse-sides-');
		const out = join(cwd, 'syllabus-cache.json');

		const { status, stderr } = runCli(CLI, cwd, [
			'--syllabus',
			join(cwd, 'missing.pdf'),
			'--out',
			out
		]);

		expect(status).toBe(1);
		expect(stderr).toContain('Syllabus PDF not found');
		expect(existsSync(out)).toBe(false);
	});

	it('fails on an unreadable Syllabus PDF without writing the cache', () => {
		const cwd = tempDir('susanin-parse-sides-');
		const notPdf = join(cwd, 'not-a.pdf');
		const out = join(cwd, 'syllabus-cache.json');
		writeFileSync(notPdf, 'This is not a PDF.');

		const { status, stderr } = runCli(CLI, cwd, ['--syllabus', notPdf, '--out', out]);

		expect(status).toBe(1);
		expect(stderr).toContain(`Could not read the Syllabus PDF at ${notPdf}`);
		expect(existsSync(out)).toBe(false);
	});
});
