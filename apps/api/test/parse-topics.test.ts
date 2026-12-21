import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { parseContent } from '../src/content';
import { runCliAsync, tempDir } from './cli-helpers';
import {
	deepSeekEnv,
	sixFieldReply,
	startFakeDeepSeek,
	type FakeDeepSeek,
	type FakeReply
} from './fake-deepseek';

const CLI = fileURLToPath(new URL('../src/topics/cli.ts', import.meta.url));
const BRIEF = fileURLToPath(new URL('./fixtures/pdf/brief-sample.pdf', import.meta.url));
const NO_SECTIONS_BRIEF = fileURLToPath(
	new URL('./fixtures/pdf/brief-no-sections.pdf', import.meta.url)
);

/** The three forged Brief Topics, matched by the forged Syllabus cache keys. */
const SIDES_CACHE = {
	'1.Sample Ferry Pier': 'left',
	'1.Fictional Clock Tower': 'supplementary',
	'2.Made-up Market': 'right'
};

let fake: FakeDeepSeek | null = null;
afterEach(async () => {
	await fake?.close();
	fake = null;
});

function writeCache(cwd: string, cache: unknown = SIDES_CACHE): string {
	const path = join(cwd, 'sides-cache.json');
	writeFileSync(path, typeof cache === 'string' ? cache : JSON.stringify(cache));
	return path;
}

function firstRunReplies(): FakeReply[] {
	return [
		sixFieldReply('First-run pier fact.'),
		sixFieldReply('First-run clock fact.'),
		sixFieldReply('First-run market fact.')
	];
}

function runTopics(
	cwd: string,
	args: string[],
	env: NodeJS.ProcessEnv = {}
): ReturnType<typeof runCliAsync> {
	return runCliAsync(CLI, cwd, args, { env });
}

const NEW_TOUR_FLAGS = ['--alias', 'HARTCO-2026', '--name', 'HARTCO-2026'];

describe('tour:parse:topics at the CLI process boundary', () => {
	it('--help prints usage and exits zero', async () => {
		const { status, stdout } = await runTopics(tempDir('susanin-parse-topics-'), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toContain(
			'Usage: pnpm tour:parse:topics --brief <pdf> --sides <json> --out <yaml>'
		);
		expect(stdout).toContain('--alias <alias>');
		expect(stdout).toContain('--name <name>');
		expect(stdout).toContain('--force-regenerate-fields');
	});

	it('requires Brief, Sides-cache and output paths with no defaults', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');

		const noBrief = await runTopics(cwd, ['--sides', cache, '--out', out]);
		expect(noBrief.status).toBe(1);
		expect(noBrief.stderr).toContain('A Brief PDF path is required.');

		const noSides = await runTopics(cwd, ['--brief', BRIEF, '--out', out]);
		expect(noSides.status).toBe(1);
		expect(noSides.stderr).toContain('A Sides cache path is required.');

		const noOut = await runTopics(cwd, ['--brief', BRIEF, '--sides', cache]);
		expect(noOut.status).toBe(1);
		expect(noOut.stderr).toContain('An output path is required.');

		expect(existsSync(out)).toBe(false);
	});

	it('a new output requires both --alias and --name with no defaults', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek(firstRunReplies());

		const neither = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out],
			deepSeekEnv(fake.apiBase)
		);
		expect(neither.status).toBe(1);
		expect(neither.stderr).toContain('--alias');
		expect(neither.stderr).toContain('--name');
		expect(existsSync(out)).toBe(false);

		const noAlias = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, '--name', 'HARTCO-2026'],
			deepSeekEnv(fake.apiBase)
		);
		expect(noAlias.status).toBe(1);
		expect(noAlias.stderr).toContain('--alias');
		expect(existsSync(out)).toBe(false);

		const noName = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, '--alias', 'HARTCO-2026'],
			deepSeekEnv(fake.apiBase)
		);
		expect(noName.status).toBe(1);
		expect(noName.stderr).toContain('--name');
		expect(existsSync(out)).toBe(false);

		const badAlias = await runTopics(
			cwd,
			[
				'--brief',
				BRIEF,
				'--sides',
				cache,
				'--out',
				out,
				'--alias',
				'bad--alias',
				'--name',
				'HARTCO-2026'
			],
			deepSeekEnv(fake.apiBase)
		);
		expect(badAlias.status).toBe(1);
		expect(badAlias.stderr).toContain('tour_alias');
		expect(existsSync(out)).toBe(false);

		const badName = await runTopics(
			cwd,
			[
				'--brief',
				BRIEF,
				'--sides',
				cache,
				'--out',
				out,
				'--alias',
				'HARTCO-2026',
				'--name',
				'   '
			],
			deepSeekEnv(fake.apiBase)
		);
		expect(badName.status).toBe(1);
		expect(badName.stderr).toContain('name');
		expect(existsSync(out)).toBe(false);
		expect(fake.requests).toHaveLength(0);
	});

	it('writes a new file with the supplied alias and trimmed display name', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd, {});
		const out = join(cwd, 'content.yaml');

		const { status } = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out,
			'--alias',
			'hartco-2026',
			'--name',
			'  Hong Kong Tour  '
		]);

		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.tour_alias).toBe('hartco-2026');
		expect(content.name).toBe('Hong Kong Tour');
	});

	it('an existing file preserves its header and rejects mismatched flags', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd, {});
		const out = join(cwd, 'content.yaml');
		const existing = [
			'tour_alias: custom-alias',
			'name: Custom Tour',
			'sections:',
			'  - number: 1',
			'    name: One',
			'    topics: []',
			''
		].join('\n');
		writeFileSync(out, existing);

		const wrongAlias = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out,
			'--alias',
			'custom-alias-2'
		]);
		expect(wrongAlias.status).toBe(1);
		expect(wrongAlias.stderr).toContain('--alias');
		expect(wrongAlias.stderr).toContain('custom-alias');
		expect(readFileSync(out, 'utf8')).toBe(existing);

		const wrongCase = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out,
			'--alias',
			'CUSTOM-ALIAS'
		]);
		expect(wrongCase.status).toBe(1);
		expect(wrongCase.stderr).toContain('--alias');
		expect(readFileSync(out, 'utf8')).toBe(existing);

		const wrongName = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out,
			'--name',
			'Other Tour'
		]);
		expect(wrongName.status).toBe(1);
		expect(wrongName.stderr).toContain('--name');
		expect(readFileSync(out, 'utf8')).toBe(existing);

		const matching = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out,
			'--alias',
			'custom-alias',
			'--name',
			'Custom Tour'
		]);
		expect(matching.status).toBe(0);
		const matchedContent = parseContent(readFileSync(out, 'utf8'));
		expect(matchedContent.tour_alias).toBe('custom-alias');
		expect(matchedContent.name).toBe('Custom Tour');

		const preserved = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out
		]);
		expect(preserved.status).toBe(0);
		const preservedContent = parseContent(readFileSync(out, 'utf8'));
		expect(preservedContent.tour_alias).toBe('custom-alias');
		expect(preservedContent.name).toBe('Custom Tour');
	});

	it('rejects mismatched flags against a legacy header defaulted to HARTCO-2026', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd, {});
		const out = join(cwd, 'content.yaml');
		const existing = 'sections: []\n';
		writeFileSync(out, existing);

		const mismatch = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out,
			'--alias',
			'other-alias'
		]);

		expect(mismatch.status).toBe(1);
		expect(mismatch.stderr).toContain('--alias');
		expect(mismatch.stderr).toContain('HARTCO-2026');
		expect(readFileSync(out, 'utf8')).toBe(existing);
	});

	it('rejects an instance flag and unknown arguments with usage', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);

		const instance = await runTopics(cwd, [
			'--brief',
			BRIEF,
			'--sides',
			cache,
			'--out',
			join(cwd, 'content.yaml'),
			'--dev'
		]);
		expect(instance.status).toBe(1);
		expect(instance.stderr).toContain('Unknown argument: --dev');
		expect(instance.stderr).toContain('Usage: pnpm tour:parse:topics');

		const unknown = await runTopics(cwd, ['--bogus']);
		expect(unknown.status).toBe(1);
		expect(unknown.stderr).toContain('Unknown argument: --bogus');
	});

	it('a missing Sides cache fails before any LLM call or file write', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stderr } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', join(cwd, 'missing.json'), '--out', out, ...NEW_TOUR_FLAGS],
			deepSeekEnv(fake.apiBase)
		);

		expect(status).toBe(1);
		expect(stderr).toContain('Sides cache');
		expect(stderr).toContain('tour:parse:sides');
		expect(fake.requests).toHaveLength(0);
		expect(existsSync(out)).toBe(false);
	});

	it('an invalid Sides cache fails before any LLM call or file write', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd, 'this is not json');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stderr } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, ...NEW_TOUR_FLAGS],
			deepSeekEnv(fake.apiBase)
		);

		expect(status).toBe(1);
		expect(stderr).toContain('not valid JSON');
		expect(fake.requests).toHaveLength(0);
		expect(existsSync(out)).toBe(false);
	});

	it('authors new Topics and always takes every Side from the cache', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');
		const prodDatabase = join(cwd, 'prod.db');
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stdout } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, ...NEW_TOUR_FLAGS],
			{ ...deepSeekEnv(fake.apiBase), DATABASE_FILE: prodDatabase }
		);

		expect(status).toBe(0);
		expect(stdout).toContain('Parsed 2 sections and 3 topics.');
		expect(fake.requests).toHaveLength(3);
		expect(existsSync(prodDatabase)).toBe(false);
		expect(existsSync(join(cwd, 'data', 'susanin-dev.db'))).toBe(false);

		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.tour_alias).toBe('HARTCO-2026');
		expect(content.name).toBe('HARTCO-2026');
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[1, 'Example Waterfront'],
			[2, 'Sample Old Town']
		]);
		expect(content.sections.flatMap((section) => section.topics).map((topic) => topic.side)).toEqual([
			'left',
			'supplementary',
			'right'
		]);
		expect(content.sections[0].topics[0].fields.what.text).toBe('First-run pier fact.');
		expect(content.sections[0].topics[1].fields.what.text).toBe('First-run clock fact.');
		expect(content.sections[1].topics[0].fields.what.text).toBe('First-run market fact.');
		expect(readFileSync(out, 'utf8')).not.toMatch(/\bgroup:/);
	});

	it('makes one sequential DeepSeek call per new Topic with the documented wire contract', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', join(cwd, 'content.yaml'), ...NEW_TOUR_FLAGS],
			deepSeekEnv(fake.apiBase)
		);
		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(3);

		const [first, second, third] = fake.requests;
		expect(first.method).toBe('POST');
		expect(first.url).toBe('/chat/completions');
		expect(first.headers.authorization).toBe('Bearer test-key');

		const body = first.body as Record<string, unknown>;
		expect(body.model).toBe('deepseek-flash');
		expect(body.thinking).toEqual({ type: 'enabled' });
		expect(body.response_format).toEqual({ type: 'text' });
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
		expect(JSON.stringify(second.body)).toContain('Fictional Clock Tower');
		expect(JSON.stringify(third.body)).toContain('Made-up Market');
	});

	it('strips search citations from Field text', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const replies = firstRunReplies();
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

		const { status } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, ...NEW_TOUR_FLAGS],
			deepSeekEnv(fake.apiBase)
		);
		expect(status).toBe(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].fields.what.text).toBe(
			'A fictional pier where the ferry docks.'
		);
	});

	it('reruns skip existing Topics, preserve their Fields, and refresh their Sides', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek(firstRunReplies());
		const first = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, ...NEW_TOUR_FLAGS],
			deepSeekEnv(fake.apiBase)
		);
		expect(first.status).toBe(0);
		await fake.close();

		// An authored correction the reparse must not undo; the other Field
		// states (unwritten and not applicable) must survive too.
		const stored = parseContent(readFileSync(out, 'utf8'));
		const pier = stored.sections[0].topics[0];
		pier.fields.what.text = 'Admin-corrected pier fact.';
		pier.fields.when = { text: '', notApplicable: false };
		pier.fields.where = { text: '', notApplicable: false };
		pier.fields.why = { text: '', notApplicable: true };
		pier.fields.who = { text: '', notApplicable: true };
		pier.fields.how = { text: '', notApplicable: false };
		writeFileSync(out, stringify(stored));
		writeCache(cwd, {
			'1.Sample Ferry Pier': 'right',
			'1.Fictional Clock Tower': 'left',
			'2.Made-up Market': 'supplementary'
		});
		fake = await startFakeDeepSeek(firstRunReplies());

		const second = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out],
			deepSeekEnv(fake.apiBase)
		);

		expect(second.status).toBe(0);
		expect(fake.requests).toHaveLength(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.tour_alias).toBe('HARTCO-2026');
		expect(content.name).toBe('HARTCO-2026');
		const rerunPier = content.sections[0].topics[0];
		expect(rerunPier.fields.what.text).toBe('Admin-corrected pier fact.');
		expect(rerunPier.fields.when.text).toBe('');
		expect(rerunPier.fields.why.notApplicable).toBe(true);
		expect(content.sections.flatMap((section) => section.topics).map((topic) => topic.side)).toEqual([
			'right',
			'left',
			'supplementary'
		]);
	});

	it('rewrites a legacy Content file dropping group keys while preserving Sections, Topics, Sides and Fields', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');
		writeFileSync(
			out,
			[
				'sections:',
				'  - number: 1',
				'    name: Example Waterfront',
				'    group: D',
				'    topics:',
				'      - name: Sample Ferry Pier',
				'        side: left',
				'        fields:',
				'          what:',
				'            text: Stored pier fact.',
				'          when:',
				'            notApplicable: true',
				'  - number: 9',
				'    name: Legacy Hillside',
				'    group: null',
				'    topics:',
				'      - name: Legacy Topic',
				'        side: right',
				'        fields:',
				'          where:',
				'            text: Stored where fact.',
				''
			].join('\n')
		);

		const { status, stderr } = await runTopics(cwd, [
			'--brief',
			NO_SECTIONS_BRIEF,
			'--sides',
			cache,
			'--out',
			out
		]);

		expect(status).toBe(0);
		expect(stderr).toContain('No Sections were detected in the Brief.');
		const raw = readFileSync(out, 'utf8');
		expect(raw).not.toMatch(/\bgroup:/);
		const content = parseContent(raw);
		expect(content.tour_alias).toBe('HARTCO-2026');
		expect(content.name).toBe('HARTCO-2026');
		expect(content.sections.map((section) => section.number)).toEqual([1, 9]);
		expect(content.sections[0].name).toBe('Example Waterfront');
		expect(content.sections[0].topics[0]).toMatchObject({
			name: 'Sample Ferry Pier',
			side: 'left'
		});
		expect(content.sections[0].topics[0].fields.what).toEqual({
			text: 'Stored pier fact.',
			notApplicable: false
		});
		expect(content.sections[0].topics[0].fields.when).toEqual({
			text: '',
			notApplicable: true
		});
		expect(content.sections[1].name).toBe('Legacy Hillside');
		expect(content.sections[1].topics[0]).toMatchObject({
			name: 'Legacy Topic',
			side: 'right'
		});
		expect(content.sections[1].topics[0].fields.where.text).toBe('Stored where fact.');
	});

	it('--force-regenerate-fields re-authors matched Topics and preserves everything else', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');
		const args = ['--brief', BRIEF, '--sides', cache, '--out', out, ...NEW_TOUR_FLAGS];
		fake = await startFakeDeepSeek(firstRunReplies());
		expect((await runTopics(cwd, args, deepSeekEnv(fake.apiBase))).status).toBe(0);
		await fake.close();

		// A hand-authored Section and Topic the Brief does not detect, and a
		// corrected Field that a forced run must replace.
		const edited = parseContent(readFileSync(out, 'utf8'));
		edited.sections[0].topics[0].fields.what.text = 'Admin-corrected pier fact.';
		edited.sections[0].topics.push({
			name: 'Admin-added Fact',
			side: null,
			fields: {
				what: { text: 'Admin-added detail.', notApplicable: false },
				when: { text: '', notApplicable: false },
				where: { text: '', notApplicable: false },
				why: { text: '', notApplicable: true },
				who: { text: '', notApplicable: true },
				how: { text: '', notApplicable: false }
			}
		});
		edited.sections.push({
			number: 9,
			name: 'Hand-authored Section',
			topics: [
				{
					name: 'Hand-authored Topic',
					side: 'left',
					fields: {
						what: { text: 'Hand-authored fact.', notApplicable: false },
						when: { text: '', notApplicable: false },
						where: { text: '', notApplicable: false },
						why: { text: '', notApplicable: true },
						who: { text: '', notApplicable: true },
						how: { text: '', notApplicable: false }
					}
				}
			]
		});
		writeFileSync(out, stringify(edited));
		const beforeFlag = readFileSync(out, 'utf8');

		// Without the flag the rerun still spends no model calls and keeps the
		// same content, only re-serialising it.
		fake = await startFakeDeepSeek([sixFieldReply('Unused reply.')]);
		const skipped = await runTopics(cwd, args, deepSeekEnv(fake.apiBase));
		expect(skipped.status).toBe(0);
		expect(fake.requests).toHaveLength(0);
		expect(parseContent(readFileSync(out, 'utf8'))).toEqual(parseContent(beforeFlag));
		await fake.close();
		const beforeForce = readFileSync(out, 'utf8');

		// The flag reprocesses exactly the three Topics the Brief detects, and
		// still re-derives every Side from the cache.
		writeCache(cwd, {
			'1.Sample Ferry Pier': 'right',
			'1.Fictional Clock Tower': 'left',
			'2.Made-up Market': 'supplementary'
		});
		fake = await startFakeDeepSeek([
			sixFieldReply('Forced pier fact.'),
			sixFieldReply('Forced clock fact.'),
			sixFieldReply('Forced market fact.')
		]);
		const forced = await runTopics(cwd, [...args, '--force-regenerate-fields'], deepSeekEnv(fake.apiBase));

		expect(forced.status).toBe(0);
		expect(fake.requests).toHaveLength(3);
		expect(readFileSync(out, 'utf8')).not.toBe(beforeForce);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => [section.number, section.name])).toEqual([
			[1, 'Example Waterfront'],
			[2, 'Sample Old Town'],
			[9, 'Hand-authored Section']
		]);
		expect(content.sections.flatMap((section) => section.topics).map((topic) => topic.name)).toEqual([
			'Sample Ferry Pier',
			'Fictional Clock Tower',
			'Admin-added Fact',
			'Made-up Market',
			'Hand-authored Topic'
		]);
		const topics = content.sections.flatMap((section) => section.topics);
		expect(topics.map((topic) => topic.side)).toEqual([
			'right',
			'left',
			null,
			'supplementary',
			'left'
		]);
		expect(topics.map((topic) => topic.fields.what.text)).toEqual([
			'Forced pier fact.',
			'Forced clock fact.',
			'Admin-added detail.',
			'Forced market fact.',
			'Hand-authored fact.'
		]);
	});

	it('an invalid existing Content file fails without touching it or calling the model', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');
		const invalid = [
			'sections:',
			'  - number: 1',
			'    name: One',
			'  - number: 1',
			'    name: Duplicate'
		].join('\n');
		writeFileSync(out, invalid);
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stderr } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out],
			deepSeekEnv(fake.apiBase)
		);

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid content file');
		expect(stderr).toContain('duplicate section number');
		expect(fake.requests).toHaveLength(0);
		expect(readFileSync(out, 'utf8')).toBe(invalid);
	});

	it('warns and leaves the Side unset when the cache does not name a Topic', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd, { '1.Sample Ferry Pier': 'left' });
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stderr } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, ...NEW_TOUR_FLAGS],
			deepSeekEnv(fake.apiBase)
		);

		expect(status).toBe(0);
		expect(stderr).toContain('Warning:');
		expect(stderr).toContain('Fictional Clock Tower');
		expect(stderr).toContain('Made-up Market');
		const content = parseContent(readFileSync(out, 'utf8'));
		const topics = content.sections.flatMap((section) => section.topics);
		expect(topics.find((topic) => topic.name === 'Sample Ferry Pier')?.side).toBe('left');
		expect(topics.find((topic) => topic.name === 'Fictional Clock Tower')?.side).toBeNull();
		expect(topics.find((topic) => topic.name === 'Made-up Market')?.side).toBeNull();
	});

	it('keeps every completed Topic when a later Topic crashes the run', async () => {
		const cwd = tempDir('susanin-parse-topics-');
		const cache = writeCache(cwd);
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek([sixFieldReply('Completed pier fact.'), { content: 'not json' }]);

		const { status, stderr } = await runTopics(
			cwd,
			['--brief', BRIEF, '--sides', cache, '--out', out, ...NEW_TOUR_FLAGS],
			deepSeekEnv(fake.apiBase)
		);

		expect(status).toBe(1);
		expect(stderr).toContain('Fictional Clock Tower');
		expect(stderr).toContain('Made-up Market');
		expect(existsSync(out)).toBe(true);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => section.number)).toEqual([1, 2]);
		expect(readFileSync(out, 'utf8')).not.toMatch(/\bgroup:/);
		expect(content.sections[0].topics.map((topic) => topic.name)).toEqual(['Sample Ferry Pier']);
		expect(content.sections[0].topics[0].fields.what.text).toBe('Completed pier fact.');
		expect(content.sections[1].topics).toHaveLength(0);
	});
});
