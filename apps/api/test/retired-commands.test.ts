import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const readJson = (path: string) =>
	JSON.parse(readFileSync(path, 'utf8')) as {
		scripts: Record<string, string>;
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
	};

const ROOT_PACKAGE = fileURLToPath(new URL('../../../package.json', import.meta.url));
const API_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url));

const RETIRED_SCRIPTS = [
	'db:reset',
	'import:content',
	'extract:content',
	'tour:parse:sides',
	'tour:parse:topics'
];
const REMAINING_SCRIPTS = [
	'db:init',
	'tour:persist',
	'tour:persist:validate',
	'tour:progress:reset',
	'quiz:parse:distractors',
	'quiz:persist'
];

const exists = (path: string) => existsSync(fileURLToPath(new URL(path, import.meta.url)));

describe('retired provisioning, parsing and extraction commands', () => {
	it('are not exposed by the root or API package scripts', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = readJson(path);
			for (const name of RETIRED_SCRIPTS) {
				expect(scripts).not.toHaveProperty(name);
			}
		}
	});

	it('exposes the remaining installation and quiz scripts at the root and in the API package', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = readJson(path);
			for (const name of REMAINING_SCRIPTS) {
				expect(scripts[name], `${name} in ${path}`).toBeTypeOf('string');
			}
		}
	});

	it('removes the retired CLI entry points and parse-only source', () => {
		for (const path of [
			'../src/extract/cli.ts',
			'../src/import/cli.ts',
			'../src/reset/cli.ts',
			'../src/sides/cli.ts',
			'../src/topics/cli.ts',
			'../src/topics/parse-topics.ts',
			'../src/extract/brief-pdf.ts',
			'../src/extract/extract.ts',
			'../src/extract/pdf-geometry.ts',
			'../src/extract/pdf-text.ts',
			'../src/extract/syllabus-pdf.ts',
			'../src/extract/syllabus.ts'
		]) {
			expect(exists(path), path).toBe(false);
		}
	});

	it('removes parse-only PDF dependencies and fixtures', () => {
		const { dependencies, devDependencies } = readJson(API_PACKAGE);
		expect(dependencies ?? {}).not.toHaveProperty('pdfjs-dist');
		expect(devDependencies ?? {}).not.toHaveProperty('pdf-lib');
		expect(exists('./fixtures/pdf')).toBe(false);
		expect(exists('./fixtures/make-pdf-fixtures.ts')).toBe(false);
	});

	it('keeps the shared DeepSeek and error helpers used by quiz:parse:distractors', () => {
		for (const path of [
			'../src/extract/deepseek.ts',
			'../src/extract/fields.ts',
			'../src/quiz/distractors.ts',
			'../src/quiz/distractors-cli.ts'
		]) {
			expect(exists(path), path).toBe(true);
		}
	});
});
