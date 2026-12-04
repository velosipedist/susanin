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

/** One scripted six-Field answer with a distinguishable what text. */
function reply(what: string): FakeReply {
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

/** The three Topics of the forged Brief, in route order. */
function firstRunReplies(): FakeReply[] {
	return [reply('First-run pier fact.'), reply('First-run clock fact.'), reply('First-run market fact.')];
}

function runExtract(
	cwd: string,
	args: string[],
	env: NodeJS.ProcessEnv,
	options: { stdin?: string; tty?: boolean } = {}
) {
	return runCliAsync(CLI, cwd, args, { env, ...options });
}

/** Seeds an existing output YAML the way a previous run or an admin left it. */
function seedExisting(out: string, sections: unknown[]): void {
	writeFileSync(out, stringify({ sections }));
}

const storedPier = {
	name: 'Sample Ferry Pier',
	side: 'left',
	fields: {
		what: { text: 'Admin-corrected pier fact.' },
		when: { text: 'An admin-authored date.' },
		where: {},
		why: { notApplicable: true },
		who: { notApplicable: true },
		how: {}
	}
};

describe('Extraction re-runs at the CLI process boundary', () => {
	it('a second run skips every existing Topic verbatim without model calls', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek(firstRunReplies());
		const first = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));
		expect(first.status).toBe(0);
		const firstText = readFileSync(out, 'utf8');
		await fake.close();

		fake = await startFakeDeepSeek(firstRunReplies());
		const second = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));

		expect(second.status).toBe(0);
		expect(fake.requests).toHaveLength(0);
		expect(readFileSync(out, 'utf8')).toBe(firstText);
		expect(second.stdout).toContain('Extracted 2 sections and 3 topics.');
		// Non-TTY runs never prompt: automation defaults to skipping.
		expect(second.stdout).not.toContain('Overwrite existing topics?');
		expect(second.stderr).not.toContain('Overwrite existing topics?');
	});

	it('skipped Topics keep Unwritten Fields and their stored Side', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		seedExisting(out, [
			{
				number: 1,
				name: 'Example Waterfront',
				group: 'B',
				topics: [
					{ name: 'Sample Ferry Pier', side: 'left', fields: {} },
					{
						name: 'Fictional Clock Tower',
						side: 'supplementary',
						fields: { what: { text: 'Stored clock fact.' } }
					}
				]
			},
			{
				number: 2,
				name: 'Sample Old Town',
				topics: [{ name: 'Made-up Market', side: 'right', fields: {} }]
			}
		]);
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(0);
		const content = parseContent(readFileSync(out, 'utf8'));
		const pier = content.sections[0].topics[0];
		expect(pier.side).toBe('left');
		expect(pier.fields.what).toEqual({ text: '', notApplicable: false });
		const clock = content.sections[0].topics[1];
		expect(clock.side).toBe('supplementary');
		expect(clock.fields.what.text).toBe('Stored clock fact.');
		const market = content.sections[1].topics[0];
		expect(market.side).toBe('right');
		expect(market.fields.what).toEqual({ text: '', notApplicable: false });
		expect(content.sections[0].group).toBe('B');
	});

	it('--overwrite-existing-topics reprocesses existing Topics', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		fake = await startFakeDeepSeek(firstRunReplies());
		const first = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));
		expect(first.status).toBe(0);
		await fake.close();

		fake = await startFakeDeepSeek([
			reply('Refreshed pier fact.'),
			reply('Refreshed clock fact.'),
			reply('Refreshed market fact.')
		]);
		const second = await runExtract(
			cwd,
			[BRIEF, '--out', out, '--overwrite-existing-topics'],
			deepSeekEnv(fake.apiBase)
		);

		expect(second.status).toBe(0);
		expect(fake.requests).toHaveLength(3);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].fields.what.text).toBe('Refreshed pier fact.');
		expect(content.sections[0].topics[1].fields.what.text).toBe('Refreshed clock fact.');
		expect(content.sections[1].topics[0].fields.what.text).toBe('Refreshed market fact.');
	});

	it('merge preserves Groups, authored content, undetected Topics and absent Sections', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		seedExisting(out, [
			{
				number: 1,
				name: 'Example Waterfront',
				group: 'B',
				topics: [
					storedPier,
					{
						name: 'Lost Landmark',
						side: 'right',
						fields: { what: { text: 'An authored fact the parser must never delete.' } }
					}
				]
			},
			{
				number: 5,
				name: 'Absent Section',
				group: 'C',
				topics: [{ name: 'Far Away Place', fields: { what: { text: 'A fact from another Brief.' } } }]
			}
		]);
		fake = await startFakeDeepSeek([reply('Fresh clock fact.'), reply('Fresh market fact.')]);

		const { status, stdout, stderr } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		// Only the two new Topics are processed; the stored Pier is skipped.
		expect(fake.requests).toHaveLength(2);
		expect(JSON.stringify(fake.requests[0].body)).toContain('Fictional Clock Tower');
		expect(JSON.stringify(fake.requests[1].body)).toContain('Made-up Market');
		expect(fake.requests.some((request) => JSON.stringify(request.body).includes('Sample Ferry Pier'))).toBe(false);
		expect(stderr).toContain('Warning:');
		expect(stderr).toContain('Lost Landmark');
		expect(stdout).toContain('Extracted 3 sections and 5 topics.');

		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections.map((section) => section.number)).toEqual([1, 2, 5]);
		const [waterfront, oldTown, absent] = content.sections;
		expect(waterfront.group).toBe('B');
		expect(waterfront.topics.map((topic) => topic.name)).toEqual([
			'Sample Ferry Pier',
			'Fictional Clock Tower',
			'Lost Landmark'
		]);
		expect(waterfront.topics[0].fields.what.text).toBe('Admin-corrected pier fact.');
		expect(waterfront.topics[0].fields.when.text).toBe('An admin-authored date.');
		expect(waterfront.topics[0].side).toBe('left');
		expect(waterfront.topics[1].fields.what.text).toBe('Fresh clock fact.');
		expect(waterfront.topics[2].fields.what.text).toBe('An authored fact the parser must never delete.');
		expect(waterfront.topics[2].side).toBe('right');
		// New Sections stay unassigned; Group decisions belong to the admin.
		expect(oldTown.group).toBeNull();
		expect(oldTown.topics[0].fields.what.text).toBe('Fresh market fact.');
		expect(absent.group).toBe('C');
		expect(absent.name).toBe('Absent Section');
		expect(absent.topics[0].name).toBe('Far Away Place');
		expect(absent.topics[0].fields.what.text).toBe('A fact from another Brief.');
	});

	it('an invalid existing output file fails without touching it', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		const invalid = stringify({
			sections: [
				{ number: 1, name: 'One', topics: [] },
				{ number: 1, name: 'Duplicate', topics: [] }
			]
		});
		writeFileSync(out, invalid);
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stderr } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(stderr).toContain('duplicate section number');
		expect(fake.requests).toHaveLength(0);
		expect(readFileSync(out, 'utf8')).toBe(invalid);
	});
});

describe('Extraction overwrite prompt at a real TTY', () => {
	/** One stored Topic of the Brief's three: 1 skipped, 2 to process. */
	function seedOneStored(out: string): void {
		seedExisting(out, [
			{
				number: 1,
				name: 'Example Waterfront',
				topics: [
					{
						name: 'Sample Ferry Pier',
						side: 'left',
						fields: { what: { text: 'Stored pier fact.' } }
					}
				]
			}
		]);
	}

	const QUESTION = '1 existing topics will be skipped, 2 will be processed. Overwrite existing topics? [y/N]';

	it('asks with the exact counts; yes is equivalent to the flag', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		seedOneStored(out);
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stdout } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase), {
			stdin: 'y\n',
			tty: true
		});

		expect(status).toBe(0);
		expect(stdout).toContain(QUESTION);
		expect(fake.requests).toHaveLength(3);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].fields.what.text).toBe('First-run pier fact.');
	});

	it('no keeps the stored Topic and processes only the new ones', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		seedOneStored(out);
		fake = await startFakeDeepSeek([reply('Fresh clock fact.'), reply('Fresh market fact.')]);

		const { status, stdout } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase), {
			stdin: 'n\n',
			tty: true
		});

		expect(status).toBe(0);
		expect(stdout).toContain(QUESTION);
		expect(fake.requests).toHaveLength(2);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].fields.what.text).toBe('Stored pier fact.');
		expect(content.sections[0].topics[0].side).toBe('left');
	});

	it('EOF on the prompt defaults to skipping', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		seedOneStored(out);
		fake = await startFakeDeepSeek([reply('Fresh clock fact.'), reply('Fresh market fact.')]);

		const { status, stdout } = await runExtract(cwd, [BRIEF, '--out', out], deepSeekEnv(fake.apiBase), {
			tty: true
		});

		expect(status).toBe(0);
		expect(stdout).toContain(QUESTION);
		expect(fake.requests).toHaveLength(2);
		const content = parseContent(readFileSync(out, 'utf8'));
		expect(content.sections[0].topics[0].fields.what.text).toBe('Stored pier fact.');
	});

	it('the flag skips the prompt entirely', async () => {
		const cwd = tempDir('susanin-extract-rerun-');
		const out = join(cwd, 'content.yaml');
		seedOneStored(out);
		fake = await startFakeDeepSeek(firstRunReplies());

		const { status, stdout } = await runExtract(
			cwd,
			[BRIEF, '--out', out, '--overwrite-existing-topics'],
			deepSeekEnv(fake.apiBase),
			{ tty: true }
		);

		expect(status).toBe(0);
		expect(stdout).not.toContain('Overwrite existing topics?');
		expect(fake.requests).toHaveLength(3);
		expect(existsSync(out)).toBe(true);
	});
});
