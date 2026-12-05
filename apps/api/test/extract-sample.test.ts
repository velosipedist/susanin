import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseContent } from '../src/import/content';
import { runCliAsync, tempDir } from './cli-helpers';
import { deepSeekEnv, sixFieldReply, startFakeDeepSeek, userPrompts, type FakeDeepSeek } from './fake-deepseek';

const CLI = fileURLToPath(new URL('../src/extract/cli.ts', import.meta.url));
const SAMPLE = fileURLToPath(new URL('./fixtures/pdf/section-sample.pdf', import.meta.url));
const SYLLABUS = fileURLToPath(new URL('./fixtures/pdf/syllabus-sample.pdf', import.meta.url));

let fake: FakeDeepSeek | null = null;
afterEach(async () => {
	await fake?.close();
	fake = null;
});

describe('Extraction of the cleared Section sample', () => {
	it('extracts Section 14 end-to-end into schema-valid YAML with a report and progress', async () => {
		const cwd = tempDir('susanin-extract-sample-');
		fake = await startFakeDeepSeek([
			sixFieldReply('A Spanish-style house overlooking Deep Water Bay.'),
			sixFieldReply('Special license plate numbers are auctioned.'),
			sixFieldReply('A luxury apartment complex on the old hotel site.')
		]);
		const out = join(cwd, 'content.yaml');

		const { status, stdout, stderr } = await runCliAsync(CLI, cwd, [SAMPLE, '--out', out], {
			env: deepSeekEnv(fake.apiBase)
		});

		expect(status).toBe(0);
		expect(stdout).toContain('Extracted 1 sections and 3 topics.');
		expect(stdout).toContain('Fields: 3 authored, 6 marked not applicable, 9 unwritten.');
		expect(stderr).toContain('[1/3] Estralita (Section 14)');
		expect(stderr).toContain('[2/3] Vehicle license plate in Hong Kong (Section 14)');
		expect(stderr).toContain(
			'[3/3] The Repulse Bay Apartment Complex (site of the old Repulse Bay Hotel) and Veranda Restaurant (Section 14)'
		);

		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[14, 'Estralita, Repulse Bay']
		]);
		// The multi-line underlined heading joins into one Topic name.
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual([
			'Estralita',
			'Vehicle license plate in Hong Kong',
			'The Repulse Bay Apartment Complex (site of the old Repulse Bay Hotel) and Veranda Restaurant'
		]);
		// No Syllabus passed: every Side stays unset and the Section unassigned.
		expect(content.sections[0].group).toBeUndefined();
		expect(content.sections[0].topics.every((topic) => topic.side === null)).toBe(true);
		expect(content.sections[0].topics[0].fields.what.text).toBe(
			'A Spanish-style house overlooking Deep Water Bay.'
		);
	});

	it('sends one sequential call per Topic carrying clean, complete Brief text', async () => {
		const cwd = tempDir('susanin-extract-sample-');
		fake = await startFakeDeepSeek([
			sixFieldReply('A Spanish-style house overlooking Deep Water Bay.'),
			sixFieldReply('Special license plate numbers are auctioned.'),
			sixFieldReply('A luxury apartment complex on the old hotel site.')
		]);

		const { status } = await runCliAsync(CLI, cwd, [SAMPLE, '--out', join(cwd, 'content.yaml')], {
			env: deepSeekEnv(fake.apiBase)
		});
		expect(status).toBe(0);

		const prompts = userPrompts(fake);
		expect(prompts).toHaveLength(3);
		expect(prompts[0]).toContain('Topic: Estralita');
		expect(prompts[1]).toContain('Topic: Vehicle license plate in Hong Kong');
		expect(prompts[2]).toContain(
			'Topic: The Repulse Bay Apartment Complex (site of the old Repulse Bay Hotel) and Veranda Restaurant'
		);

		// Each Topic's content is the paragraphs up to the next heading, no further.
		expect(prompts[0]).toContain('Air House');
		expect(prompts[0]).toContain('tennis court');
		expect(prompts[0]).not.toContain('license plate numbers are up for auction');
		expect(prompts[1]).toContain('bauhinia emblem');
		expect(prompts[1]).not.toContain('Repulse Bay area is one of the most expensive');
		expect(prompts[2]).toContain('Many Splendoured Thing');
		expect(prompts[2]).toContain('bloody battle');
		// The trailing page number never enters the Brief text.
		expect(prompts[2]).not.toContain('\n49');

		// PDF artifacts are cleaned: the raised "nd" of "2nd" rejoins its line.
		expect(prompts[1]).toContain('the number “18”');
		expect(prompts[1]).toContain('16.5 million. 2nd highest');
		expect(prompts[1]).not.toContain('number nd');
	});
});

describe('Extraction of both cleared samples together (Brief + Syllabus)', () => {
	it('assigns null Sides and warns on the deliberately unmatched names, writing the syllabus cache', async () => {
		const cwd = tempDir('susanin-extract-both-');
		fake = await startFakeDeepSeek([
			sixFieldReply('A Spanish-style house overlooking Deep Water Bay.'),
			sixFieldReply('Special license plate numbers are auctioned.'),
			sixFieldReply('A luxury apartment complex on the old hotel site.')
		]);
		const out = join(cwd, 'content.yaml');

		const { status, stdout, stderr } = await runCliAsync(
			CLI,
			cwd,
			[SAMPLE, '--syllabus', SYLLABUS, '--out', out],
			{ env: deepSeekEnv(fake.apiBase) }
		);

		expect(status).toBe(0);
		expect(stdout).toContain('Extracted 1 sections and 3 topics.');

		// The Syllabus item names deliberately differ from the Brief headings, so
		// every Side stays null (omitted in the YAML) and the names are warned about.
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics.every((topic) => topic.side === null)).toBe(true);
		const yamlText = readFileSync(out, 'utf8');
		expect(yamlText).not.toContain('side:');
		expect(stderr).toContain('No Syllabus match');
		expect(stderr).toContain('Estralita');
		expect(stderr).toContain('Vehicle license plate in Hong Kong');
		expect(stderr).toContain(
			'The Repulse Bay Apartment Complex (site of the old Repulse Bay Hotel) and Veranda Restaurant'
		);

		// The cache is built from the Syllabus table: row number is the Section,
		// numbered items only (sub-bullets excluded), sides by x-position.
		const cache = JSON.parse(readFileSync(join(cwd, 'syllabus-cache.json'), 'utf8'));
		expect(cache).toEqual({
			'13.Sport and recreation': 'supplementary',
			'13.Introduction to Southern District': 'supplementary',
			'14.Information of the walking tour': 'supplementary',
			'14.Cheng Yu Tung\u2019s mansion': 'right',
			'14.Repulse Bay': 'right',
			'14.fung shui': 'right',
			'15.Pre-walking tour briefing': 'supplementary',
			'15.Tourist attractions:': 'supplementary',
			'15.Reminder:': 'supplementary'
		});
	});
});
