import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { FIELD_KEYS } from '@susanin/shared';
import { openDatabase, type SusaninDatabase } from '../src/db';
import {
	accounts,
	fieldStates,
	groupSections,
	groups,
	inviteAttempts,
	sections,
	topicFields,
	topics
} from '../src/db/schema';
import {
	devFile,
	FIXTURE,
	prodEnv,
	prodFile,
	provisionFixture,
	provisionWalkedState,
	runCli,
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';

const CLI = fileURLToPath(new URL('../src/persist/cli.ts', import.meta.url));

function tempDir(): string {
	return makeTempDir('susanin-persist-');
}

/** Runs the persist CLI as a real subprocess in an isolated working directory. */
function runPersist(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCli(CLI, cwd, args, options);
}

/** Writes a Content file into the temp directory and returns its path. */
function writeContent(cwd: string, content: unknown): string {
	const path = join(cwd, 'content.yaml');
	writeFileSync(path, stringify(content));
	return path;
}

function fieldsOf(db: SusaninDatabase, topicId: number) {
	return db
		.select()
		.from(topicFields)
		.where(eq(topicFields.topicId, topicId))
		.orderBy(topicFields.key)
		.all();
}

function assignmentOf(db: SusaninDatabase, sectionNumber: number) {
	return db
		.select()
		.from(groupSections)
		.where(eq(groupSections.sectionNumber, sectionNumber))
		.all();
}

describe('tour:persist at the CLI process boundary', () => {
	it('--help prints usage and exits zero', () => {
		const { status, stdout } = runPersist(tempDir(), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toContain('Usage: pnpm tour:persist --dev|--prod --file <yaml>');
	});

	it('requires exactly one instance and an explicit Content file', () => {
		const cwd = tempDir();
		const file = writeContent(cwd, { sections: [] });

		const noInstance = runPersist(cwd, ['--file', file]);
		expect(noInstance.status).toBe(1);
		expect(noInstance.stderr).toMatch(/instance is required.*--dev or --prod/);
		expect(noInstance.stderr).toContain('Usage: pnpm tour:persist');

		const noFile = runPersist(cwd, ['--dev']);
		expect(noFile.status).toBe(1);
		expect(noFile.stderr).toMatch(/Content file path is required/);
		expect(noFile.stderr).toContain('Usage: pnpm tour:persist');

		for (const args of [['--dev', '--dev'], ['--prod', '--prod'], ['--dev', '--prod']]) {
			const doubled = runPersist(cwd, args);
			expect(doubled.status).toBe(1);
			expect(doubled.stderr).toMatch(/exactly one of --dev or --prod/);
		}

		const unknown = runPersist(cwd, ['--dev', '--file', file, '--reset-progress']);
		expect(unknown.status).toBe(1);
		expect(unknown.stderr).toMatch(/Unknown argument: --reset-progress/);

		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('replaces content, resets progress and keeps accounts, memberships and attempts', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const before = snapshotOf(devFile(cwd));
		expect(before.states).toHaveLength(4);

		const file = writeContent(cwd, {
			sections: [
				{
					number: 1,
					name: 'Replacement Waterfront',
					group: 'E',
					topics: [
						{
							name: 'Fresh Pier',
							side: 'right',
							fields: {
								what: { text: 'A fresh fictional pier.' },
								when: { text: 'Built in a fresh invented year.' },
								where: { text: 'At the fresh example waterfront.' },
								why: { notApplicable: true },
								who: { notApplicable: true },
								how: { text: 'Walk to the fresh pier gate.' }
							}
						},
						{
							name: 'Fresh Tower',
							side: 'left',
							fields: {
								what: { text: 'A fresh fictional clock tower.' }
							}
						}
					]
				},
				{ number: 2, name: 'Preserved Assignment Town', topics: [] },
				{ number: 3, name: 'Cleared Assignment Hillside', group: null, topics: [] }
			]
		});

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', file], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).toContain('Persisted 3 sections and 2 topics.');
		expect(stdout).not.toContain('Type "prod"');

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).orderBy(sections.number).all()).toEqual([
			{ number: 1, name: 'Replacement Waterfront' },
			{ number: 2, name: 'Preserved Assignment Town' },
			{ number: 3, name: 'Cleared Assignment Hillside' }
		]);

		const replacementTopics = db
			.select()
			.from(topics)
			.where(eq(topics.sectionNumber, 1))
			.orderBy(topics.position)
			.all();
		expect(replacementTopics.map((topic) => [topic.position, topic.name, topic.side])).toEqual([
			[1, 'Fresh Pier', 'right'],
			[2, 'Fresh Tower', 'left']
		]);

		const pierFields = fieldsOf(db, replacementTopics[0].id);
		expect(pierFields.map((field) => field.key)).toEqual([...FIELD_KEYS].sort());
		expect(pierFields.find((field) => field.key === 'what')).toEqual(
			expect.objectContaining({ text: 'A fresh fictional pier.', notApplicable: false })
		);
		expect(pierFields.find((field) => field.key === 'why')).toEqual(
			expect.objectContaining({ text: '', notApplicable: true })
		);
		expect(pierFields.find((field) => field.key === 'who')).toEqual(
			expect.objectContaining({ text: '', notApplicable: true })
		);
		expect(pierFields.find((field) => field.key === 'how')).toEqual(
			expect.objectContaining({ text: 'Walk to the fresh pier gate.' })
		);
		const towerFields = fieldsOf(db, replacementTopics[1].id);
		expect(towerFields.find((field) => field.key === 'what')?.text).toBe(
			'A fresh fictional clock tower.'
		);
		expect(towerFields.filter((field) => field.text === '')).toHaveLength(5);

		// Present replaces, absent preserves, explicit null clears.
		expect(assignmentOf(db, 1)).toEqual([{ groupName: 'E', sectionNumber: 1 }]);
		expect(assignmentOf(db, 2)).toEqual([{ groupName: 'B', sectionNumber: 2 }]);
		expect(assignmentOf(db, 3)).toEqual([]);

		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual(before.accounts);
		expect(db.select().from(inviteAttempts).all()).toEqual(before.attempts);
		expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(before.groups);
		close();
	});

	it('a partial Content file produces a partial Tour and deletes absent Sections', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const file = writeContent(cwd, {
			sections: [
				{
					number: 4,
					name: 'Only Imaginary Bay',
					topics: [{ name: 'Only Sample Beach', side: 'left' }]
				}
			]
		});

		const { status } = runPersist(cwd, ['--dev', '--file', file]);
		expect(status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).all()).toEqual([
			{ number: 4, name: 'Only Imaginary Bay' }
		]);
		expect(db.select().from(topics).all()).toEqual([
			expect.objectContaining({ sectionNumber: 4, position: 1, name: 'Only Sample Beach' })
		]);
		// Absent group: the stored D assignment survives the partial replacement.
		expect(assignmentOf(db, 4)).toEqual([{ groupName: 'D', sectionNumber: 4 }]);
		expect(db.select().from(groupSections).all()).toEqual([
			{ groupName: 'D', sectionNumber: 4 }
		]);
		close();
	});

	it('an empty Content file removes every Section, Topic, Field and assignment', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const before = snapshotOf(devFile(cwd));
		const file = writeContent(cwd, { sections: [] });

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(0);
		expect(stdout).toContain('Persisted 0 sections and 0 topics.');
		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).all()).toEqual([]);
		expect(db.select().from(topics).all()).toEqual([]);
		expect(db.select().from(topicFields).all()).toEqual([]);
		expect(db.select().from(groupSections).all()).toEqual([]);
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual(before.accounts);
		expect(db.select().from(inviteAttempts).all()).toEqual(before.attempts);
		expect(db.select().from(groups).orderBy(groups.name).all()).toEqual(before.groups);
		close();
	});

	it('resets every Field State while keeping accounts and memberships', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const before = snapshotOf(devFile(cwd));

		const { status } = runPersist(cwd, ['--dev', '--file', FIXTURE], { stdin: '' });

		expect(status).toBe(0);
		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual(before.accounts);
		expect(db.select().from(inviteAttempts).all()).toEqual(before.attempts);
		close();
	});

	it('applies present, absent and null Group values without deleting other assignments', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const file = writeContent(cwd, {
			sections: [
				{ number: 1, name: 'One', group: 'E', topics: [] },
				{ number: 2, name: 'Two', topics: [] },
				{ number: 3, name: 'Three', group: null, topics: [] },
				{ number: 4, name: 'Four', topics: [] },
				{ number: 5, name: 'Five', group: 'A', topics: [] }
			]
		});

		expect(runPersist(cwd, ['--dev', '--file', file]).status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(groupSections).orderBy(groupSections.sectionNumber).all()).toEqual([
			{ groupName: 'E', sectionNumber: 1 },
			{ groupName: 'B', sectionNumber: 2 },
			{ groupName: 'D', sectionNumber: 4 },
			{ groupName: 'A', sectionNumber: 5 }
		]);
		close();
	});
});

describe('tour:persist prod safety', () => {
	/** A two-topic file whose counts differ from the walked-through database. */
	function replacementContent(cwd: string): string {
		return writeContent(cwd, {
			sections: [
				{
					number: 1,
					name: 'Only Imaginary Bay',
					group: 'E',
					topics: [
						{
							name: 'Only Sample Beach',
							side: 'left',
							fields: {
								what: { text: 'A replacement fictional beach.' },
								why: { notApplicable: true }
							}
						},
						{ name: 'Second Sample Tower' }
					]
				}
			]
		});
	}

	it('shows exact database and Content-file counts and proceeds on the typed word prod', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));
		const file = replacementContent(cwd);

		const { status, stdout } = runPersist(cwd, ['--prod', '--file', file], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Field States to destroy: 4 \(2 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/Sections stored: 5; 4 absent from the Content file and deleted/);
		expect(stdout).toMatch(/Topics stored and replaced: 8/);
		expect(stdout).toMatch(/Fields stored and replaced: 48/);
		expect(stdout).toMatch(/Group→section assignments stored: 5/);
		expect(stdout).toMatch(
			/Content file: Sections 1, Topics 2; Fields: 1 authored, 1 not applicable, 10 unwritten/
		);
		expect(stdout).toMatch(/Type "prod" to proceed/);

		const { db, close } = openDatabase(prodFile(cwd));
		expect(db.select().from(sections).all()).toEqual([
			{ number: 1, name: 'Only Imaginary Bay' }
		]);
		expect(db.select().from(topics).all()).toHaveLength(2);
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual(before.accounts);
		close();
	});

	it('a wrong answer aborts nonzero with nothing written', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));
		const file = replacementContent(cwd);

		const { status, stdout, stderr } = runPersist(cwd, ['--prod', '--file', file], {
			stdin: 'yes\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Type "prod" to proceed/);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('EOF on stdin aborts nonzero with nothing written', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));
		const file = replacementContent(cwd);

		const { status, stdout, stderr } = runPersist(cwd, ['--prod', '--file', file], {
			stdin: '',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Field States to destroy: 4/);
		expect(stdout).toMatch(/Type "prod" to proceed/);
		expect(stderr).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('dev never prompts or shows the destruction summary', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const before = snapshotOf(devFile(cwd));

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', FIXTURE], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).not.toContain('Type "prod" to proceed');
		expect(stdout).not.toContain('Field States to destroy');
		expect(snapshotOf(devFile(cwd)).states).toEqual([]);
		expect(snapshotOf(devFile(cwd)).accounts).toEqual(before.accounts);
	});
});

describe('tour:persist prerequisites leave everything untouched', () => {
	it('a missing Content file fails nonzero and points at tour:parse:topics', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const before = snapshotOf(devFile(cwd));

		const { status, stderr } = runPersist(cwd, [
			'--dev',
			'--file',
			join(cwd, 'missing.yaml')
		]);

		expect(status).toBe(1);
		expect(stderr).toMatch(/not found/i);
		expect(stderr).toContain('tour:parse:topics');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('an invalid Content file fails nonzero and points at tour:parse:topics', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const before = snapshotOf(devFile(cwd));
		const file = join(cwd, 'invalid.yaml');
		writeFileSync(file, 'sections:\n  - number: 1\n    name: One\n  - number: 1\n    name: Two\n');

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid content file');
		expect(stderr).toContain('duplicate section number');
		expect(stderr).toContain('tour:parse:topics');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('missing Groups fail nonzero and point at db:init', () => {
		const cwd = tempDir();
		const { close } = openDatabase(devFile(cwd));
		close();
		const before = snapshotOf(devFile(cwd));
		const file = writeContent(cwd, { sections: [{ number: 1, name: 'One', group: 'A' }] });

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('Groups A, B, C, D, E are missing');
		expect(stderr).toContain('db:init');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('an uninitialized database fails without creating a file and points at db:init', () => {
		const cwd = tempDir();
		const file = writeContent(cwd, { sections: [{ number: 1, name: 'One', group: 'A' }] });

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('db:init');
		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('an existing empty database file fails without being migrated', () => {
		const cwd = tempDir();
		mkdirSync(join(cwd, 'data'), { recursive: true });
		writeFileSync(devFile(cwd), '');
		const before = readFileSync(devFile(cwd));
		const file = writeContent(cwd, { sections: [{ number: 1, name: 'One', group: 'A' }] });

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('schema is incomplete');
		expect(stderr).toContain('db:init');
		expect(readFileSync(devFile(cwd))).toEqual(before);
	});
});
