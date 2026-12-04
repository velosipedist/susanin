import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { parseContent } from '../src/import/content';
import { runCliAsync, tempDir } from './cli-helpers';
import { startFakeDeepSeek, type FakeDeepSeek, type FakeReply } from './fake-deepseek';

const CLI = fileURLToPath(new URL('../src/extract/cli.ts', import.meta.url));
const BRIEF = fileURLToPath(new URL('./fixtures/pdf/brief-sample.pdf', import.meta.url));

let fake: FakeDeepSeek | null = null;
afterEach(async () => {
	await fake?.close();
	fake = null;
});

function deepSeekEnv(apiBase: string): NodeJS.ProcessEnv {
	return { DEEPSEEK_API_BASE: apiBase, DEEPSEEK_API_KEY: 'test-key' };
}

/** A valid six-Field answer with a distinguishable what text. */
function ok(what: string): FakeReply {
	return {
		content: JSON.stringify({
			what: { text: what },
			when: {},
			where: {},
			why: { notApplicable: true },
			who: { notApplicable: true },
			how: {}
		})
	};
}

/** An HTTP error that honors Retry-After: 0 so retry tests stay fast. */
function httpError(status: number): FakeReply {
	return { status, headers: { 'Retry-After': '0' } };
}

const malformed: FakeReply = { content: 'this is not json' };
const whitespace: FakeReply = { content: '   ' };
const overLength: FakeReply = {
	content: JSON.stringify({
		what: { text: 'x'.repeat(501) },
		when: {},
		where: {},
		why: {},
		who: {},
		how: {}
	})
};

function runExtract(cwd: string, out: string, env: NodeJS.ProcessEnv, timeoutMs?: number) {
	return runCliAsync(CLI, cwd, [BRIEF, '--out', out], { env, timeoutMs });
}

describe('Extraction transport failure budget', () => {
	it('retries HTTP 500 with backoff honoring Retry-After, then succeeds', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([
			httpError(500),
			httpError(500),
			ok('Pier after retries.'),
			ok('Clock fact.'),
			ok('Market fact.')
		]);

		const { status } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		// Two failed attempts for the first Topic, then one success each: 5 calls.
		expect(fake.requests).toHaveLength(5);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].fields.what.text).toBe('Pier after retries.');
		expect(content.sections.flatMap((s) => s.topics)).toHaveLength(3);
	});

	it('retries HTTP 429 honoring Retry-After, then succeeds', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([
			httpError(429),
			ok('Pier after 429.'),
			ok('Clock fact.'),
			ok('Market fact.')
		]);

		const { status } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(4);
		expect(parseContent(readFileSync(out, 'utf8')).sections[0].topics[0].fields.what.text).toBe('Pier after 429.');
	});

	it('crashes on the fourth HTTP error for one Topic, writing nothing when none completed', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([httpError(500)]);

		const { status, stderr } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(fake.requests).toHaveLength(4);
		expect(stderr).toContain('HTTP 500');
		expect(existsSync(out)).toBe(false);
	});

	it('retries a connection reset, then succeeds', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([
			{ reset: true },
			ok('Pier after reset.'),
			ok('Clock fact.'),
			ok('Market fact.')
		]);

		const { status } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(4);
		expect(parseContent(readFileSync(out, 'utf8')).sections[0].topics[0].fields.what.text).toBe('Pier after reset.');
	});
});

describe('Extraction content failure budget', () => {
	it('re-attempts malformed JSON exactly once, then succeeds', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([malformed, ok('Pier re-attempted.'), ok('Clock fact.'), ok('Market fact.')]);

		const { status } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(4);
		expect(parseContent(readFileSync(out, 'utf8')).sections[0].topics[0].fields.what.text).toBe('Pier re-attempted.');
	});

	it('crashes immediately on the second malformed JSON, writing nothing when none completed', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([malformed]);

		const { status, stderr } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(fake.requests).toHaveLength(2);
		expect(stderr).toContain('malformed JSON');
		expect(existsSync(out)).toBe(false);
	});

	it('treats whitespace-only content as malformed and crashes after one re-attempt', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([whitespace]);

		const { status, stderr } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(fake.requests).toHaveLength(2);
		expect(stderr).toContain('malformed JSON');
		expect(existsSync(out)).toBe(false);
	});

	it('re-attempts over-500-character Field text once, then succeeds', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([overLength, ok('Pier within limit.'), ok('Clock fact.'), ok('Market fact.')]);

		const { status } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(4);
		expect(parseContent(readFileSync(out, 'utf8')).sections[0].topics[0].fields.what.text).toBe('Pier within limit.');
	});

	it('crashes on the second over-500-character Field text', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([overLength]);

		const { status, stderr } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(fake.requests).toHaveLength(2);
		expect(stderr).toContain('500');
		expect(existsSync(out)).toBe(false);
	});
});

describe('Extraction crash-safe output', () => {
	it('preserves exactly the completed Topics and lists what is missing', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		// Pier succeeds; Clock Tower fails malformed twice; Market is never reached.
		fake = await startFakeDeepSeek([ok('Completed pier fact.'), malformed]);

		const { status, stderr } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(existsSync(out)).toBe(true);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics.map((t) => t.name)).toEqual(['Sample Ferry Pier']);
		expect(content.sections[0].topics[0].fields.what.text).toBe('Completed pier fact.');
		expect(content.sections[1].topics).toHaveLength(0);
		expect(stderr).toContain('Fictional Clock Tower');
		expect(stderr).toContain('Made-up Market');
	});

	it('a crash preserves existing merged content', async () => {
		const cwd = tempDir('susanin-extract-fail-');
		const out = join(cwd, 'content.yaml');
		writeFileSync(out, stringify({
			sections: [
				{
					number: 1,
					name: 'Example Waterfront',
					group: 'B',
					topics: [{ name: 'Sample Ferry Pier', side: 'left', fields: { what: { text: 'Stored pier fact.' } } }]
				},
				{
					number: 5,
					name: 'Absent Section',
					group: 'C',
					topics: [{ name: 'Far Away Place', fields: { what: { text: 'A fact from another Brief.' } } }]
				}
			]
		}));
		// Pier is skipped (stored); Clock Tower fails malformed twice.
		fake = await startFakeDeepSeek([malformed]);

		const { status } = await runExtract(cwd, out, deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((s) => s.number)).toEqual([1, 2, 5]);
		expect(content.sections[0].group).toBe('B');
		expect(content.sections[0].topics[0].fields.what.text).toBe('Stored pier fact.');
		expect(content.sections[0].topics[0].side).toBe('left');
		expect(content.sections[2].group).toBe('C');
		expect(content.sections[2].topics[0].fields.what.text).toBe('A fact from another Brief.');
	});
});
