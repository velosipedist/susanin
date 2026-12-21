import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseContent } from '../src/content';
import { runCliAsync, tempDir } from './cli-helpers';
import {
	deepSeekEnv,
	sixFieldReply,
	startFakeDeepSeek,
	userPrompts,
	type FakeDeepSeek,
	type FakeReply
} from './fake-deepseek';

const CLI = fileURLToPath(new URL('../src/topics/cli.ts', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/pdf/${name}`, import.meta.url));

let fake: FakeDeepSeek | null = null;
afterEach(async () => {
	await fake?.close();
	fake = null;
});

/** Runs the CLI against one forged fixture with scripted replies and an empty Sides cache. */
async function runFixture(name: string, replies: FakeReply[]) {
	const cwd = tempDir('susanin-parse-topics-detection-');
	fake = await startFakeDeepSeek(replies);
	const sides = join(cwd, 'sides-cache.json');
	writeFileSync(sides, '{}');
	const out = join(cwd, 'content.yaml');
	const result = await runCliAsync(
		CLI,
		cwd,
		[
			'--brief',
			fixture(name),
			'--sides',
			sides,
			'--out',
			out,
			'--alias',
			'HARTCO-2026',
			'--name',
			'HARTCO-2026'
		],
		{ env: deepSeekEnv(fake.apiBase) }
	);
	return { ...result, out };
}

describe('tour:parse:topics detection edge cases on forged fixtures', () => {
	it('emits a Section with no underlined Topics empty and warns, never losing it', async () => {
		const { status, stdout, stderr, out } = await runFixture('brief-no-topics.pdf', []);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 1 sections and 0 topics.');
		expect(stderr).toContain('Warning: Section 3 – Quiet Stretch has no detected Topics.');
		expect(fake?.requests).toHaveLength(0);

		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[3, 'Quiet Stretch']
		]);
		expect(content.sections[0].topics).toEqual([]);
	});

	it('never turns table-of-contents entries into Sections', async () => {
		const { status, stdout, out } = await runFixture('brief-toc.pdf', [sixFieldReply('A fictional pier.')]);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 1 sections and 1 topics.');
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[1, 'Example Waterfront']
		]);
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual(['Sample Ferry Pier']);
	});

	it('joins a Section name that wraps across lines', async () => {
		const { status, out } = await runFixture('brief-wrapped-section.pdf', [
			sixFieldReply('A fictional landmark.')
		]);

		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[23, 'A Very Long Section Name That Wraps Onto a Second Line']
		]);
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual(['Made-up Landmark']);
	});

	it('ignores underlined front and back matter headings and their prose', async () => {
		const { status, stdout, out } = await runFixture('brief-back-matter.pdf', [
			sixFieldReply('A pretend lighthouse.')
		]);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 1 sections and 1 topics.');
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual(['Fictional Lighthouse']);

		const prompts = userPrompts(fake);
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain('A pretend lighthouse on the example headland.');
		expect(prompts[0]).not.toContain('Invented front matter');
		expect(prompts[0]).not.toContain('Invented back matter');
	});

	it('rejects underlined lines outside the 3–90 character bounds', async () => {
		const { status, stdout, out } = await runFixture('brief-topic-bounds.pdf', [
			sixFieldReply('Only the valid heading.')
		]);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 1 sections and 1 topics.');
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual(['Valid Heading']);
		expect(fake?.requests).toHaveLength(1);
	});

	it('reuses the stored Section on duplicate Section numbers, keeping valid YAML', async () => {
		const { status, stdout, out } = await runFixture('brief-duplicate-section.pdf', [
			sixFieldReply('A fictional pier.'),
			sixFieldReply('A fictional tower.')
		]);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 1 sections and 2 topics.');
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[5, 'Refreshed Name']
		]);
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual(['Sample Pier', 'Sample Tower']);
	});

	it('joins a multi-line underlined heading into one Topic name', async () => {
		const { status, stdout, out } = await runFixture('brief-multiline-topic.pdf', [
			sixFieldReply('One joined Topic.')
		]);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 1 sections and 1 topics.');
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual([
			'A Long Underlined Topic Heading That Continues On The Next Line'
		]);
		const prompts = userPrompts(fake);
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain('One Topic with a joined name, not two.');
	});

	it('detects a Section numbered above 25 within the generic bound', async () => {
		const { status, stdout, out } = await runFixture('brief-beyond-25.pdf', [
			sixFieldReply('A fictional landmark above the old cap.')
		]);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 1 sections and 1 topics.');
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[101, 'Example Centenary']
		]);
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual(['Beyond-Bound Landmark']);
	});

	it('warns and writes an empty file when the Brief has no Sections at all', async () => {
		const { status, stderr, out } = await runFixture('brief-no-sections.pdf', []);

		expect(status).toBe(0);
		expect(stderr).toContain('Warning: No Sections were detected in the Brief.');
		expect(fake?.requests).toHaveLength(0);
		expect(parseContent(readFileSync(out, 'utf8')).sections).toEqual([]);
	});
});
