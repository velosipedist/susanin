import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT_FILE } from '../src/content-cli';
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

function deepSeekEnv(apiBase: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	return { DEEPSEEK_API_BASE: apiBase, DEEPSEEK_API_KEY: 'test-key', ...extra };
}

/** The three scripted six-Field answers for the forged Brief's three Topics. */
function happyReplies(): FakeReply[] {
	return [
		{
			content: JSON.stringify({
				what: { text: 'A fictional pier where the example ferry docks.' },
				when: { text: 'Built in the invented year 1901.' },
				where: {},
				why: { notApplicable: true },
				who: { notApplicable: true },
				how: { text: 'Walk the example promenade to the pier gate.' }
			})
		},
		{
			content: JSON.stringify({
				what: { text: 'A fictional clock tower.' },
				when: {},
				where: { text: 'At the eastern edge of the example waterfront.' },
				why: { notApplicable: true },
				who: { notApplicable: true },
				how: {}
			})
		},
		{
			content: JSON.stringify({
				what: { text: 'A pretend market square.' },
				when: { text: 'Open daily in the invented calendar.' },
				where: { text: 'In the old town.' },
				why: { text: 'A trade hub.' },
				who: { text: 'Run by pretend merchants.' },
				how: { text: 'Walk the market lane.' }
			})
		}
	];
}

function runExtract(cwd: string, args: string[], env: NodeJS.ProcessEnv) {
	return runCliAsync(CLI, cwd, args, { env });
}

describe('Extraction at the CLI process boundary', () => {
	it('extracts the forged Brief into schema-valid YAML with a report and progress', async () => {
		const cwd = tempDir('susanin-extract-');
		fake = await startFakeDeepSeek(happyReplies());
		const out = join(cwd, 'content.yaml');

		const { status, stdout, stderr } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(stdout).toContain('Extracted 2 sections and 3 topics.');
		expect(stdout).toContain('Fields: 11 authored, 4 marked not applicable, 3 unwritten.');
		expect(stderr).toContain('[1/3] Sample Ferry Pier (Section 1)');
		expect(stderr).toContain('[2/3] Fictional Clock Tower (Section 1)');
		expect(stderr).toContain('[3/3] Made-up Market (Section 2)');

		expect(existsSync(out)).toBe(true);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[1, 'Example Waterfront'],
			[2, 'Sample Old Town']
		]);
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual([
			'Sample Ferry Pier',
			'Fictional Clock Tower'
		]);
		// No Syllabus in this ticket: every Side stays unset and new Sections unassigned.
		expect(content.sections.every((section) => section.group === null)).toBe(true);
		expect(content.sections.flatMap((section) => section.topics).every((topic) => topic.side === null)).toBe(true);

		const pier = content.sections[0].topics[0];
		expect(pier.fields.what.text).toBe('A fictional pier where the example ferry docks.');
		expect(pier.fields.where).toEqual({ text: '', notApplicable: false });
		expect(pier.fields.why).toEqual({ text: '', notApplicable: true });
	});

	it('makes one sequential DeepSeek call per Topic with the documented wire contract', async () => {
		const cwd = tempDir('susanin-extract-');
		fake = await startFakeDeepSeek(happyReplies());

		const { status } = await runExtract(cwd, [BRIEF, '--out', join(cwd, 'content.yaml')], deepSeekEnv(fake.apiBase));
		expect(status).toBe(0);

		expect(fake.requests).toHaveLength(3);
		const [first, second, third] = fake.requests;
		expect(first.method).toBe('POST');
		expect(first.url).toBe('/chat/completions');
		expect(first.headers.authorization).toBe('Bearer test-key');

		const body = first.body as Record<string, unknown>;
		expect(body.model).toBe('deepseek-flash');
		expect(body.thinking).toEqual({ type: 'enabled' });
		expect(body.response_format).toEqual({ type: 'json_object' });
		expect(body.tools).toEqual([{ type: 'deepseek_web_search', name: 'deepseek_web_search' }]);
		expect(body).not.toHaveProperty('reasoning_effort');

		const messages = body.messages as Array<{ role: string; content: string }>;
		const system = messages.find((message) => message.role === 'system')?.content ?? '';
		const user = messages.find((message) => message.role === 'user')?.content ?? '';
		expect(system).toContain('json');
		expect(system).toContain('"what"');
		expect(system).toContain('"how"');
		expect(user).toContain('Sample Ferry Pier');
		expect(user).toContain('A fictional pier where the example ferry docks.');
		expect(user).toContain('Built in the invented year 1901.');

		// Sequential, one per Topic, in route order.
		expect((second.body as Record<string, unknown>).messages).toBeDefined();
		expect(JSON.stringify(second.body)).toContain('Fictional Clock Tower');
		expect(JSON.stringify(third.body)).toContain('Made-up Market');
	});

	it('strips search citations from Field text', async () => {
		const cwd = tempDir('susanin-extract-');
		const replies = happyReplies();
		replies[0] = {
			content: JSON.stringify({
				what: { text: 'A fictional pier【1】 where the ferry docks[2].' },
				when: {},
				where: {},
				why: { notApplicable: true },
				who: { notApplicable: true },
				how: {}
			})
		};
		fake = await startFakeDeepSeek(replies);
		const out = join(cwd, 'content.yaml');

		const { status } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));
		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].fields.what.text).toBe('A fictional pier where the ferry docks.');
	});

	it('writes unwritten Fields as {} and marked Fields as notApplicable in the YAML', async () => {
		const cwd = tempDir('susanin-extract-');
		fake = await startFakeDeepSeek(happyReplies());
		const out = join(cwd, 'content.yaml');

		const { status } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));
		expect(status).toBe(0);
		const text = readFileSync(out, 'utf8');
		expect(text).toContain('where: {}');
		expect(text).toContain('notApplicable: true');
	});

	it('creates missing parent directories for --out', async () => {
		const cwd = tempDir('susanin-extract-');
		fake = await startFakeDeepSeek(happyReplies());
		const out = join(cwd, 'nested', 'deep', 'content.yaml');

		const { status } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));
		expect(status).toBe(0);
		expect(existsSync(out)).toBe(true);
	});

	it('defaults --out to _local/content.yaml at the repo root', async () => {
		const cwd = tempDir('susanin-extract-');
		fake = await startFakeDeepSeek(happyReplies());
		const original = existsSync(DEFAULT_CONTENT_FILE) ? readFileSync(DEFAULT_CONTENT_FILE, 'utf8') : null;
		try {
			const { status } = await runExtract(cwd, [BRIEF], deepSeekEnv(fake.apiBase));
			expect(status).toBe(0);
			expect(existsSync(DEFAULT_CONTENT_FILE)).toBe(true);
			expect(parseContent(readFileSync(DEFAULT_CONTENT_FILE, 'utf8')).sections).toHaveLength(2);
		} finally {
			if (original === null) rmSync(DEFAULT_CONTENT_FILE, { force: true });
			else writeFileSync(DEFAULT_CONTENT_FILE, original);
		}
	});
});

describe('Extraction usage and failure boundaries', () => {
	it('--help prints usage and exits zero', async () => {
		const { status, stdout } = await runExtract(tempDir('susanin-extract-'), ['--help'], {});
		expect(status).toBe(0);
		expect(stdout).toContain('Usage: pnpm extract:content');
	});

	it('an unknown argument fails with usage', async () => {
		const { status, stderr } = await runExtract(tempDir('susanin-extract-'), [BRIEF, '--bogus'], {});
		expect(status).toBe(1);
		expect(stderr).toContain('Unknown argument: --bogus');
		expect(stderr).toContain('Usage:');
	});

	it('a missing Brief path fails', async () => {
		const { status, stderr } = await runExtract(tempDir('susanin-extract-'), [], {});
		expect(status).toBe(1);
		expect(stderr).toContain('Brief PDF path is required');
	});

	it('a missing Brief file fails without writing output', async () => {
		const cwd = tempDir('susanin-extract-');
		const out = join(cwd, 'content.yaml');
		const { status, stderr } = await runExtract(cwd, [join(cwd, 'missing.pdf'), '--out', out], {
			DEEPSEEK_API_KEY: 'test-key'
		});
		expect(status).toBe(1);
		expect(stderr).toContain('Brief PDF not found');
		expect(existsSync(out)).toBe(false);
	});

	it('a missing API key fails before any work', async () => {
		const cwd = tempDir('susanin-extract-');
		const { status, stderr } = await runExtract(cwd, [BRIEF, '--out', join(cwd, 'content.yaml')], {
			DEEPSEEK_API_KEY: ''
		});
		expect(status).toBe(1);
		expect(stderr).toContain('DEEPSEEK_API_KEY is required');
	});

	it('an HTTP error from the model fails nonzero and writes nothing', async () => {
		const cwd = tempDir('susanin-extract-');
		fake = await startFakeDeepSeek([{ status: 500, headers: { 'Retry-After': '0' } }]);
		const out = join(cwd, 'content.yaml');
		const { status, stderr } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));
		expect(status).toBe(1);
		expect(stderr).toContain('HTTP 500');
		expect(existsSync(out)).toBe(false);
	});

	it('malformed model JSON fails nonzero', async () => {
		const cwd = tempDir('susanin-extract-');
		fake = await startFakeDeepSeek([{ content: 'this is not json' }]);
		const out = join(cwd, 'content.yaml');
		const { status, stderr } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));
		expect(status).toBe(1);
		expect(stderr).toContain('malformed JSON');
		expect(existsSync(out)).toBe(false);
	});
});
