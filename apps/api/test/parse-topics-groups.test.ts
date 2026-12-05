import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import type { Group } from '@susanin/shared';
import { parseContent, type ContentSection } from '../src/import/content';
import { runCliAsync, tempDir } from './cli-helpers';
import {
	deepSeekEnv,
	sixFieldReply,
	startFakeDeepSeek,
	type FakeDeepSeek
} from './fake-deepseek';

const CLI = fileURLToPath(new URL('../src/topics/cli.ts', import.meta.url));
const fixture = (name: string) =>
	fileURLToPath(new URL(`./fixtures/pdf/${name}`, import.meta.url));

let fake: FakeDeepSeek | null = null;
afterEach(async () => {
	await fake?.close();
	fake = null;
});

function writeSides(cwd: string): string {
	const path = join(cwd, 'sides-cache.json');
	writeFileSync(path, '{}');
	return path;
}

function runTopics(
	cwd: string,
	args: string[],
	env: NodeJS.ProcessEnv = {}
): ReturnType<typeof runCliAsync> {
	return runCliAsync(CLI, cwd, args, { env });
}

/** Runs the command against one committed Brief fixture with an empty Sides cache. */
async function runBrief(name: string) {
	const cwd = tempDir('susanin-parse-topics-groups-');
	const out = join(cwd, 'content.yaml');
	const sides = writeSides(cwd);
	const result = await runTopics(cwd, [
		'--brief',
		fixture(name),
		'--sides',
		sides,
		'--out',
		out
	]);
	return { ...result, cwd, out };
}

/** The expected contiguous distributions: extras go to the earlier Groups. */
const splitCases: Array<{ name: string; sections: number; groups: Group[] }> = [
	{
		name: 'brief-25-sections.pdf',
		sections: 25,
		groups: [
			'A', 'A', 'A', 'A', 'A',
			'B', 'B', 'B', 'B', 'B',
			'C', 'C', 'C', 'C', 'C',
			'D', 'D', 'D', 'D', 'D',
			'E', 'E', 'E', 'E', 'E'
		]
	},
	{
		name: 'brief-23-sections.pdf',
		sections: 23,
		groups: [
			'A', 'A', 'A', 'A', 'A',
			'B', 'B', 'B', 'B', 'B',
			'C', 'C', 'C', 'C', 'C',
			'D', 'D', 'D', 'D',
			'E', 'E', 'E', 'E'
		]
	},
	{
		name: 'brief-3-sections.pdf',
		sections: 3,
		groups: ['A', 'B', 'C']
	},
	{
		name: 'brief-no-sections.pdf',
		sections: 0,
		groups: []
	}
];

describe('the group→section map bootstrapped into the Content file', () => {
	for (const testCase of splitCases) {
		it(`splits ${testCase.sections} detected Sections into contiguous A–E chunks`, async () => {
			const { status, cwd, out } = await runBrief(testCase.name);

			expect(status).toBe(0);
			const sections = parseContent(readFileSync(out, 'utf8')).sections;
			expect(sections).toHaveLength(testCase.sections);
			expect(sections.map((section) => section.number)).toEqual(
				Array.from({ length: testCase.sections }, (_, index) => index + 1)
			);
			expect(sections.map((section) => section.group)).toEqual(testCase.groups);
			// The split is file work: neither instance database appears.
			expect(existsSync(join(cwd, 'data', 'susanin-dev.db'))).toBe(false);
			expect(existsSync(join(cwd, 'data', 'susanin-prod.db'))).toBe(false);
		});
	}

	it('reruns preserve groups, keep an explicit null and fill only Sections with no group key', async () => {
		const cwd = tempDir('susanin-parse-topics-groups-');
		const out = join(cwd, 'content.yaml');
		const sides = writeSides(cwd);
		const args = ['--brief', fixture('brief-3-sections.pdf'), '--sides', sides, '--out', out];

		expect((await runTopics(cwd, args)).status).toBe(0);
		const first = parseContent(readFileSync(out, 'utf8'));
		expect(first.sections.map((section) => section.group)).toEqual(['A', 'B', 'C']);

		// An admin remap, an explicit clear and a deliberately unfilled Section.
		const edited = structuredClone(first);
		edited.sections[0].group = 'D';
		edited.sections[1].group = null;
		delete edited.sections[2].group;
		writeFileSync(out, stringify(edited));

		expect((await runTopics(cwd, args)).status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => section.group)).toEqual(['D', null, 'C']);
		expect(readFileSync(out, 'utf8')).toContain('group: null');
	});

	it('writes the full split even when a later Section fails to author', async () => {
		const cwd = tempDir('susanin-parse-topics-groups-');
		const out = join(cwd, 'content.yaml');
		const sides = writeSides(cwd);
		fake = await startFakeDeepSeek([sixFieldReply('Completed pier fact.'), { content: 'not json' }]);

		const { status } = await runTopics(
			cwd,
			['--brief', fixture('brief-sample.pdf'), '--sides', sides, '--out', out],
			deepSeekEnv(fake.apiBase)
		);

		expect(status).toBe(1);
		const sections: ContentSection[] = parseContent(readFileSync(out, 'utf8')).sections;
		expect(sections.map((section) => [section.number, section.group])).toEqual([
			[1, 'A'],
			[2, 'B']
		]);
		expect(sections[0].topics.map((topic) => topic.name)).toEqual(['Sample Ferry Pier']);
		expect(sections[1].topics).toEqual([]);
	});
});
