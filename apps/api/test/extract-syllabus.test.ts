import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { parseContent } from '../src/import/content';
import { runCliAsync, tempDir } from './cli-helpers';
import { deepSeekEnv, sixFieldReply, startFakeDeepSeek, type FakeDeepSeek } from './fake-deepseek';

const CLI = fileURLToPath(new URL('../src/extract/cli.ts', import.meta.url));
const BRIEF = fileURLToPath(new URL('./fixtures/pdf/brief-sample.pdf', import.meta.url));
const SYLLABUS = fileURLToPath(new URL('./fixtures/pdf/syllabus-forged.pdf', import.meta.url));
const BEYOND_BRIEF = fileURLToPath(new URL('./fixtures/pdf/brief-beyond-25.pdf', import.meta.url));
const BEYOND_SYLLABUS = fileURLToPath(new URL('./fixtures/pdf/syllabus-beyond-25.pdf', import.meta.url));

let fake: FakeDeepSeek | null = null;
afterEach(async () => {
	await fake?.close();
	fake = null;
});

/** Three scripted answers for the forged Brief's three Topics. */
function replies() {
	return [sixFieldReply('A fictional pier.'), sixFieldReply('A fictional clock.'), sixFieldReply('A pretend market.')];
}

function cachePath(cwd: string): string {
	return join(cwd, 'syllabus-cache.json');
}

function readCache(cwd: string): Record<string, unknown> {
	return JSON.parse(readFileSync(cachePath(cwd), 'utf8'));
}

describe('Syllabus Sides at the CLI process boundary', () => {
	it('assigns left/supplementary/right by x-position through normalized-exact matching, excluding sub-bullets', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		fake = await startFakeDeepSeek(replies());
		const out = join(cwd, 'content.yaml');

		const { status, stderr } = await runCliAsync(CLI, cwd, [BRIEF, '--syllabus', SYLLABUS, '--out', out], {
			env: deepSeekEnv(fake.apiBase)
		});

		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		const [waterfront, oldTown] = content.sections;
		// "Sample Ferry Pier" matches the lowercase left item; "Fictional Clock
		// Tower" matches the plural supplementary item; "Made-up Market" the right.
		expect(waterfront.topics[0].side).toBe('left');
		expect(waterfront.topics[1].side).toBe('supplementary');
		expect(oldTown.topics[0].side).toBe('right');
		expect(stderr).not.toContain('No Syllabus match');

		// Numbered items only: the roman sub-bullet, the digit-leading continuation
		// and the dash item never become cache entries.
		expect(readCache(cwd)).toEqual({
			'1.sample ferry pier': 'left',
			'1.Fictional Clock Towers': 'supplementary',
			'2.Made-up Market': 'right'
		});
	});

	it('maps a Section numbered above 25 from the Syllabus into the cache', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		fake = await startFakeDeepSeek([sixFieldReply('A fictional landmark above the old cap.')]);
		const out = join(cwd, 'content.yaml');

		const { status, stderr } = await runCliAsync(
			CLI,
			cwd,
			[BEYOND_BRIEF, '--syllabus', BEYOND_SYLLABUS, '--out', out],
			{ env: deepSeekEnv(fake.apiBase) }
		);

		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[101, 'Example Centenary']
		]);
		expect(content.sections[0].topics[0].side).toBe('left');
		expect(readCache(cwd)).toEqual({ '101.Beyond-Bound Landmark': 'left' });
		expect(stderr).not.toContain('No Syllabus match');
	});

	it('a run without --syllabus reuses an existing cache verbatim, never rebuilding it', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		const out = join(cwd, 'content.yaml');
		// A hand-corrected cache whose values differ from the forged PDF's.
		const seeded = {
			'1.Sample Ferry Pier': 'right',
			'1.Fictional Clock Tower': 'left',
			'2.Made-up Market': 'supplementary'
		};
		writeFileSync(cachePath(cwd), JSON.stringify(seeded));
		fake = await startFakeDeepSeek(replies());

		const { status } = await runCliAsync(CLI, cwd, [BRIEF, '--out', out], { env: deepSeekEnv(fake.apiBase) });

		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].side).toBe('right');
		expect(content.sections[0].topics[1].side).toBe('left');
		expect(content.sections[1].topics[0].side).toBe('supplementary');
		expect(readCache(cwd)).toEqual(seeded);
	});

	it('passing --syllabus always rebuilds the cache so corrections propagate', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		const out = join(cwd, 'content.yaml');
		writeFileSync(cachePath(cwd), JSON.stringify({ '1.Sample Ferry Pier': 'supplementary', 'stale.key': 'left' }));
		fake = await startFakeDeepSeek(replies());

		const { status } = await runCliAsync(CLI, cwd, [BRIEF, '--syllabus', SYLLABUS, '--out', out], {
			env: deepSeekEnv(fake.apiBase)
		});

		expect(status).toBe(0);
		const cache = readCache(cwd);
		expect(cache).toEqual({
			'1.sample ferry pier': 'left',
			'1.Fictional Clock Towers': 'supplementary',
			'2.Made-up Market': 'right'
		});
		expect(cache['stale.key']).toBeUndefined();
	});

	it('no cache and no flag leaves every Side unset, with no unmatched warning', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		fake = await startFakeDeepSeek(replies());
		const out = join(cwd, 'content.yaml');

		const { status, stderr } = await runCliAsync(CLI, cwd, [BRIEF, '--out', out], { env: deepSeekEnv(fake.apiBase) });

		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.flatMap((section) => section.topics).every((topic) => topic.side === null)).toBe(true);
		expect(stderr).not.toContain('No Syllabus match');
		expect(existsSync(cachePath(cwd))).toBe(false);
	});

	it('a cache null becomes an omitted Side, kept distinct from supplementary', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		const out = join(cwd, 'content.yaml');
		writeFileSync(
			cachePath(cwd),
			JSON.stringify({ '1.Sample Ferry Pier': null, '1.Fictional Clock Tower': 'supplementary', '2.Made-up Market': 'right' })
		);
		fake = await startFakeDeepSeek(replies());

		const { status, stderr } = await runCliAsync(CLI, cwd, [BRIEF, '--out', out], { env: deepSeekEnv(fake.apiBase) });

		expect(status).toBe(0);
		const text = readFileSync(out, 'utf8');
		const content = parseContent(text);
		expect(content.sections[0].topics[0].side).toBeNull();
		expect(content.sections[0].topics[1].side).toBe('supplementary');
		expect(content.sections[1].topics[0].side).toBe('right');
		// The null Side is omitted, not written as `side: null`: only two sides appear.
		expect((text.match(/side:/g) ?? []).length).toBe(2);
		// A deliberate cache null is a match, not an unmatched name.
		expect(stderr).not.toContain('No Syllabus match');
	});

	it('skipped Topics keep their stored Side even when a fresh cache disagrees', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		const out = join(cwd, 'content.yaml');
		writeFileSync(
			out,
			stringify({
				sections: [
					{ number: 1, name: 'Example Waterfront', topics: [{ name: 'Sample Ferry Pier', side: 'right', fields: {} }] }
				]
			})
		);
		// The pier is skipped; only the clock and market are processed.
		fake = await startFakeDeepSeek([sixFieldReply('A fictional clock.'), sixFieldReply('A pretend market.')]);

		const { status } = await runCliAsync(CLI, cwd, [BRIEF, '--syllabus', SYLLABUS, '--out', out], {
			env: deepSeekEnv(fake.apiBase)
		});

		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		// The forged cache says left, but the skipped pier keeps its stored right.
		expect(content.sections[0].topics[0].side).toBe('right');
	});

	it('a missing Syllabus file fails nonzero without writing output', async () => {
		const cwd = tempDir('susanin-extract-syllabus-');
		const out = join(cwd, 'content.yaml');
		const { status, stderr } = await runCliAsync(
			CLI,
			cwd,
			[BRIEF, '--syllabus', join(cwd, 'missing.pdf'), '--out', out],
			{ env: { DEEPSEEK_API_KEY: 'test-key' } }
		);
		expect(status).toBe(1);
		expect(stderr).toContain('Syllabus PDF not found');
		expect(existsSync(out)).toBe(false);
	});

	it('--syllabus without a path fails with usage', async () => {
		const { status, stderr } = await runCliAsync(CLI, tempDir('susanin-extract-syllabus-'), [BRIEF, '--syllabus'], {});
		expect(status).toBe(1);
		expect(stderr).toContain('--syllabus needs a path');
	});
});
