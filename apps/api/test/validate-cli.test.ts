import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { contentFields, contentTopic } from './content-builders';
import {
	devFile,
	FIXTURE,
	prodFile,
	provisionSchema,
	runCli,
	tempDir as makeTempDir
} from './cli-helpers';

const VALIDATE = fileURLToPath(new URL('../src/persist/validate-cli.ts', import.meta.url));
const PERSIST = fileURLToPath(new URL('../src/persist/cli.ts', import.meta.url));
const ROOT_PACKAGE = fileURLToPath(new URL('../../../package.json', import.meta.url));
const API_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url));

function tempDir(): string {
	return makeTempDir('susanin-persist-validate-');
}

function runValidate(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCli(VALIDATE, cwd, args, options);
}

function runPersist(cwd: string, args: string[]) {
	return runCli(PERSIST, cwd, args);
}

function writeYaml(cwd: string, value: unknown, name = 'content.yaml'): string {
	const path = join(cwd, name);
	writeFileSync(path, stringify(value));
	return path;
}

/** One valid Content file carrying superset keys at every object level. */
function contentWithSupersets(): Record<string, unknown> {
	return {
		tour_alias: 'HARTCO-2026',
		name: 'HARTCO-2026',
		source: { snapshot: 'research' },
		sections: [
			{
				number: 1,
				name: 'One',
				group: 'Ignored',
				topics: [
					{
						name: 'Topic',
						side: 'left',
						extra_topic: true,
						milestones: [
							{
								name: 'Milestone',
								extra_milestone: 'ignored',
								fields: contentFields({
									what: { text: 'Fact.', extra_entry: 1 },
									whatt: { text: 'Typos are tolerated as superset keys.' }
								})
							}
						]
					}
				]
			}
		]
	};
}

/** One invalid Content file whose errors span Topics, Milestones and Sections. */
function invalidContent(): Record<string, unknown> {
	return {
		tour_alias: 'HARTCO-2026',
		name: 'HARTCO-2026',
		sections: [
			{
				number: 1,
				name: 'One',
				topics: [
					{ name: 'Missing Milestones' },
					{
						name: 'Missing Field Keys',
						milestones: [
							{
								name: 'First',
								fields: { what: { text: 'Fact.' }, when: {}, where: {}, who: {}, how: {} }
							},
							{
								name: 'Second',
								fields: { where: {}, who: {}, how: {} }
							}
						]
					}
				]
			},
			{ number: 1, name: 'Duplicate Section', topics: [] }
		]
	};
}

const INVALID_PATHS = [
	'sections.0.topics.0.milestones',
	'sections.0.topics.1.milestones.0.fields.why',
	'sections.0.topics.1.milestones.1.fields.what',
	'sections.0.topics.1.milestones.1.fields.when',
	'sections.0.topics.1.milestones.1.fields.why',
	'sections.1.number: duplicate section number'
];

describe('tour:persist:validate scripts', () => {
	it('are exposed at the root and in the API package', () => {
		for (const path of [ROOT_PACKAGE, API_PACKAGE]) {
			const { scripts } = JSON.parse(readFileSync(path, 'utf8')) as {
				scripts: Record<string, string>;
			};
			expect(scripts['tour:persist:validate'], path).toBeTypeOf('string');
		}
	});
});

describe('tour:persist:validate argument contract', () => {
	it('--help prints usage and exits zero', () => {
		const { status, stdout } = runValidate(tempDir(), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toContain('Usage: pnpm tour:persist:validate --file <yaml>');
	});

	it('requires --file and rejects unknown arguments including instance flags', () => {
		const cwd = tempDir();
		const file = writeYaml(cwd, contentWithSupersets());

		const noFile = runValidate(cwd, []);
		expect(noFile.status).toBe(1);
		expect(noFile.stderr).toMatch(/Content file path is required/);
		expect(noFile.stderr).toContain('Usage: pnpm tour:persist:validate');

		for (const args of [['--file'], ['--file', '--dev']]) {
			const result = runValidate(cwd, args);
			expect(result.status, args.join(' ')).toBe(1);
			expect(result.stderr).toContain('Usage: pnpm tour:persist:validate');
		}

		for (const args of [
			['--dev', '--file', file],
			['--prod', '--file', file],
			['--file', file, '--dev'],
			['--file', file, '--staging'],
			['--file', file, '--reset-progress'],
			['--file', file, 'extra'],
			['--file', file, '--file', file]
		]) {
			const result = runValidate(cwd, args);
			expect(result.status, args.join(' ')).toBe(1);
			expect(result.stderr, args.join(' ')).toContain('Usage: pnpm tour:persist:validate');
		}
	});

	it('rejects invalid arguments on a fresh directory without creating a database', () => {
		const cwd = tempDir();
		const file = writeYaml(cwd, contentWithSupersets());

		for (const args of [
			[],
			['--dev', '--file', file],
			['--file', file, '--staging'],
			['--file', file, 'HARTCO-2026']
		]) {
			expect(runValidate(cwd, args).status, args.join(' ')).toBe(1);
		}

		expect(existsSync(devFile(cwd))).toBe(false);
		expect(existsSync(prodFile(cwd))).toBe(false);
	});
});

describe('tour:persist:validate file-only behaviour', () => {
	it('prints the Tour identity and content counts and exits zero without touching any database', () => {
		const cwd = tempDir();
		const ignoredDatabase = join(cwd, 'ignored.db');

		const { status, stdout, stderr } = runValidate(cwd, ['--file', FIXTURE], {
			stdin: '',
			env: { DATABASE_FILE: ignoredDatabase, SUSANIN_INSTANCE: 'prod' }
		});

		expect(status).toBe(0);
		expect(stderr).toBe('');
		expect(stdout).toContain('HARTCO-2026');
		expect(stdout).toMatch(/Tour "HARTCO-2026" \(HARTCO-2026\)/);
		expect(stdout).toMatch(/Sections: 5\b/);
		expect(stdout).toMatch(/Topics: 8\b/);
		expect(stdout).toMatch(/Milestones: 9\b/);
		expect(stdout).toMatch(/25 authored/);
		expect(stdout).toMatch(/9 not applicable/);
		expect(stdout).toMatch(/20 unwritten/);
		expect(stdout).not.toContain('Type "prod"');
		expect(readdirSync(cwd)).toEqual([]);
		expect(existsSync(ignoredDatabase)).toBe(false);
	});

	it('accepts superset keys exactly as tour:persist does', () => {
		const cwd = tempDir();
		const file = writeYaml(cwd, contentWithSupersets());

		const validated = runValidate(cwd, ['--file', file]);
		expect(validated.status).toBe(0);
		expect(validated.stdout).toMatch(/Sections: 1\b/);
		expect(validated.stdout).toMatch(/Topics: 1\b/);
		expect(validated.stdout).toMatch(/Milestones: 1\b/);
		expect(validated.stdout).toMatch(/1 authored/);
		expect(validated.stdout).toMatch(/0 not applicable/);
		expect(validated.stdout).toMatch(/5 unwritten/);
		expect(readdirSync(cwd)).toEqual(['content.yaml']);

		provisionSchema(cwd);
		const persisted = runPersist(cwd, ['--dev', '--file', file]);
		expect(persisted.status).toBe(0);
		expect(persisted.stdout).toContain('Persisted 1 sections, 1 topics and 1 milestones.');
		expect(persisted.stdout).toContain('Fields: 1 authored, 0 marked not applicable, 5 unwritten.');
	});

	it('fails nonzero for a missing file without creating a database', () => {
		const cwd = tempDir();
		const missing = join(cwd, 'missing.yaml');

		const { status, stdout, stderr } = runValidate(cwd, ['--file', missing]);

		expect(status).toBe(1);
		expect(stdout).toBe('');
		expect(stderr).toMatch(/Content file not found/i);
		expect(stderr).toContain(missing);
		expect(readdirSync(cwd)).toEqual([]);
	});

	it('fails nonzero for broken YAML', () => {
		const cwd = tempDir();
		const file = join(cwd, 'broken.yaml');
		writeFileSync(file, 'sections: [');

		const { status, stderr } = runValidate(cwd, ['--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid content file');
		expect(stderr).toMatch(/YAML syntax error/);
	});

	it('lists every invalid path in one pass and rejects the same paths as tour:persist', () => {
		const cwd = tempDir();
		const file = writeYaml(cwd, invalidContent());

		const validated = runValidate(cwd, ['--file', file]);
		expect(validated.status).toBe(1);
		expect(validated.stderr).toContain('Invalid content file');
		for (const path of INVALID_PATHS) {
			expect(validated.stderr, path).toContain(path);
		}

		provisionSchema(cwd);
		const persisted = runPersist(cwd, ['--dev', '--file', file]);
		expect(persisted.status).toBe(1);
		expect(persisted.stderr).toContain('Invalid content file');
		for (const path of INVALID_PATHS) {
			expect(persisted.stderr, path).toContain(path);
		}
	});

	it('accepts explicit unwritten Field entries and only hides notApplicable: true', () => {
		const cwd = tempDir();
		const file = writeYaml(cwd, {
			tour_alias: 'HARTCO-2026',
			name: 'HARTCO-2026',
			sections: [
				{
					number: 1,
					name: 'One',
					topics: [
						contentTopic('Topic', {
							milestones: [
								{
									name: 'Milestone',
									fields: contentFields({
										what: { text: 'Authored fact.' },
										when: null,
										where: {},
										why: { text: '' },
										who: { text: null },
										how: { notApplicable: true }
									})
								}
							]
						})
					]
				}
			]
		});

		const { status, stdout } = runValidate(cwd, ['--file', file]);

		expect(status).toBe(0);
		expect(stdout).toMatch(/1 authored/);
		expect(stdout).toMatch(/1 not applicable/);
		expect(stdout).toMatch(/4 unwritten/);
	});
});
