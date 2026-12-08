import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as {
	scripts: Record<string, string>;
};

const ROOT_PACKAGE = fileURLToPath(new URL('../../../package.json', import.meta.url));
const API_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url));

const RETIRED_SCRIPTS = ['db:reset', 'import:content', 'extract:content'];
const PIPELINE_SCRIPTS = ['db:init', 'tour:parse:sides', 'tour:parse:topics', 'tour:persist'];

describe('retired provisioning and extraction commands', () => {
	it('are not exposed by the root or API package scripts', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = readJson(path);
			for (const name of RETIRED_SCRIPTS) {
				expect(scripts).not.toHaveProperty(name);
			}
		}
	});

	it('exposes the four pipeline commands at the root and in the API package', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = readJson(path);
			for (const name of PIPELINE_SCRIPTS) {
				expect(scripts[name]).toBeTypeOf('string');
			}
		}
	});

	it('exposes quiz:persist at the root and in the API package', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = readJson(path);
			expect(scripts['quiz:persist']).toBeTypeOf('string');
		}
	});

	it('exposes quiz:parse:distractors at the root and in the API package', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = readJson(path);
			expect(scripts['quiz:parse:distractors']).toBeTypeOf('string');
		}
	});

	it('removes the retired CLI entry points', () => {
		for (const path of [
			'../src/extract/cli.ts',
			'../src/import/cli.ts',
			'../src/reset/cli.ts'
		]) {
			expect(existsSync(fileURLToPath(new URL(path, import.meta.url)))).toBe(false);
		}
	});
});
