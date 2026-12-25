import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { FIELD_KEYS } from '@susanin/shared';
import { parseContent } from '../src/content';
import { openDatabase, type SusaninDatabase } from '../src/db';
import {
	accounts,
	blindReplyChoices,
	blindRuns,
	fieldStates,
	inviteAttempts,
	milestoneFields,
	milestones,
	quizOptions,
	quizQuestions,
	quizzes,
	sections,
	topics,
	tours
} from '../src/db/schema';
import { persistContent } from '../src/persist/persist';
import { writeMilestoneFieldStates } from '../src/store/field-states';
import {
	devFile,
	firstMilestoneOf,
	FIXTURE,
	prodEnv,
	prodFile,
	provisionFixture,
	provisionSchema,
	provisionWalkedState,
	runCli,
	runCliAsync,
	snapshotOf,
	tempDir as makeTempDir
} from './cli-helpers';
import { contentMilestone, contentTopic } from './content-builders';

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

/** Runs the persist CLI under a pseudo-terminal for interactive confirmations. */
function runPersistTty(
	cwd: string,
	args: string[],
	options: { stdin?: string; env?: NodeJS.ProcessEnv } = {}
) {
	return runCliAsync(CLI, cwd, args, { ...options, tty: true });
}

/** Sets one Tour's Admin-touched flag directly. */
function setAdminTouched(file: string, alias: string): void {
	const { db, close } = openDatabase(file);
	try {
		db.update(tours).set({ adminTouched: true }).where(eq(tours.alias, alias)).run();
	} finally {
		close();
	}
}

/** Writes a Content file into the temp directory with a valid Tour header. */
function writeContent(
	cwd: string,
	content: Record<string, unknown>,
	name = 'content.yaml'
): string {
	const path = join(cwd, name);
	writeFileSync(path, stringify({ tour_alias: 'HARTCO-2026', name: 'HARTCO-2026', ...content }));
	return path;
}

/** Persists a Content file in-process, for multi-Tour database setup. */
function persistFileContent(file: string, contentPath: string): void {
	const { db, close } = openDatabase(file);
	try {
		persistContent({ db, content: parseContent(readFileSync(contentPath, 'utf8')) });
	} finally {
		close();
	}
}

/** Adds one Quiz with a completed Blind Run reply for an Account. */
function addQuizProgress(db: SusaninDatabase, accountId: number): void {
	const quiz = db
		.insert(quizzes)
		.values({ code: 'sample-history', name: 'Sample History' })
		.returning({ id: quizzes.id })
		.get();
	const question = db
		.insert(quizQuestions)
		.values({ quizId: quiz!.id, number: 1, text: 'Sample question?' })
		.returning({ id: quizQuestions.id })
		.get();
	const options = [0, 1, 2, 3].map(
		(index) =>
			db
				.insert(quizOptions)
				.values({
					questionId: question!.id,
					slotId: null,
					position: index + 1,
					text: `Option ${index + 1}`,
					isCorrect: index === 0
				})
				.returning({ id: quizOptions.id })
				.get()!
	);
	const run = db
		.insert(blindRuns)
		.values({
			quizId: quiz!.id,
			accountId,
			status: 'completed',
			startedAt: 1,
			completedAt: 2
		})
		.returning({ id: blindRuns.id })
		.get();
	db.insert(blindReplyChoices)
		.values({
			runId: run!.id,
			questionId: question!.id,
			slotId: null,
			optionId: options[0].id
		})
		.run();
}

function fieldsOfMilestone(db: SusaninDatabase, milestoneId: number) {
	return db
		.select()
		.from(milestoneFields)
		.where(eq(milestoneFields.milestoneId, milestoneId))
		.orderBy(milestoneFields.key)
		.all();
}

function fieldsOf(db: SusaninDatabase, topicId: number) {
	return fieldsOfMilestone(db, firstMilestoneOf(db, topicId).id);
}

function milestonesOfTopic(db: SusaninDatabase, topicId: number) {
	return db
		.select()
		.from(milestones)
		.where(eq(milestones.topicId, topicId))
		.orderBy(milestones.position)
		.all();
}

/** Looks up one stored Tour by alias. */
function tourByAlias(db: SusaninDatabase, alias: string) {
	const tour = db.select().from(tours).where(eq(tours.alias, alias)).get();
	if (!tour) throw new Error(`No Tour with alias ${alias}.`);
	return tour;
}

/** Adds one Account and returns its id. */
function addAccount(db: SusaninDatabase, telegramId: number, displayName: string): number {
	const account = db
		.insert(accounts)
		.values({ telegramId, displayName, createdAt: 1 })
		.returning({ id: accounts.id })
		.get();
	if (!account) throw new Error('Could not create Account.');
	return account.id;
}

/** Sections stored for one Tour, in route order. */
function sectionsOf(db: SusaninDatabase, tourId: number) {
	return db
		.select()
		.from(sections)
		.where(eq(sections.tourId, tourId))
		.orderBy(sections.number)
		.all();
}

/** Topics stored for one Tour, in insertion order. */
function topicsOf(db: SusaninDatabase, tourId: number) {
	return db.select().from(topics).where(eq(topics.tourId, tourId)).orderBy(topics.id).all();
}

/** Reads the first stored Topic of one Tour. */
function firstTopicOf(db: SusaninDatabase, tourId: number) {
	const [topic] = topicsOf(db, tourId);
	if (!topic) throw new Error(`No Topic exists for Tour ${tourId}.`);
	return topic;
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

		const duplicateFile = runPersist(cwd, ['--dev', '--file', file, '--file', file]);
		expect(duplicateFile.status).toBe(1);
		expect(duplicateFile.stderr).toMatch(/--file may be passed only once/);
		expect(duplicateFile.stderr).toContain('Usage: pnpm tour:persist');

		expect(existsSync(devFile(cwd))).toBe(false);
	});

	it('replaces content, resets progress and keeps accounts and attempts', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const before = snapshotOf(devFile(cwd));
		expect(before.states).toHaveLength(4);

		const file = writeContent(cwd, {
			sections: [
				{
					number: 1,
					name: 'Replacement Waterfront',
					topics: [
						contentTopic('Fresh Pier', {
							side: 'right',
							milestones: [
								contentMilestone('Original Pier', {
									what: { text: 'A fresh fictional pier.' },
									when: { text: 'Built in a fresh invented year.' },
									where: { text: 'At the fresh example waterfront.' },
									why: { notApplicable: true },
									who: { notApplicable: true },
									how: { text: 'Walk to the fresh pier gate.' }
								}),
								contentMilestone('Rebuilt Pier')
							]
						}),
						contentTopic('Fresh Tower', {
							side: 'left',
							fields: {
								what: { text: 'A fresh fictional clock tower.' }
							}
						})
					]
				},
				{ number: 2, name: 'Second Town', topics: [] },
				{ number: 3, name: 'Third Hillside', topics: [] }
			]
		});

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', file], { stdin: '' });

		expect(status).toBe(0);
		expect(stdout).toContain('Persisted 3 sections, 2 topics and 3 milestones.');
		expect(stdout).not.toContain('Type "prod"');

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).orderBy(sections.number).all()).toEqual([
			{ tourId: 1, number: 1, name: 'Replacement Waterfront' },
			{ tourId: 1, number: 2, name: 'Second Town' },
			{ tourId: 1, number: 3, name: 'Third Hillside' }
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

		const pierMilestones = milestonesOfTopic(db, replacementTopics[0].id);
		expect(pierMilestones.map((milestone) => [milestone.position, milestone.name])).toEqual([
			[1, 'Original Pier'],
			[2, 'Rebuilt Pier']
		]);
		expect(
			milestonesOfTopic(db, replacementTopics[1].id).map((milestone) => milestone.name)
		).toEqual(['Overview']);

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
		expect(
			fieldsOfMilestone(db, pierMilestones[1].id).every(
				(field) => field.text === '' && !field.notApplicable
			)
		).toBe(true);
		const towerFields = fieldsOf(db, replacementTopics[1].id);
		expect(towerFields.find((field) => field.key === 'what')?.text).toBe(
			'A fresh fictional clock tower.'
		);
		expect(towerFields.filter((field) => field.text === '')).toHaveLength(5);

		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual(before.accounts);
		expect(db.select().from(inviteAttempts).all()).toEqual(before.attempts);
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
					topics: [contentTopic('Only Sample Beach', { side: 'left' })]
				}
			]
		});

		const { status } = runPersist(cwd, ['--dev', '--file', file]);
		expect(status).toBe(0);

		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).all()).toEqual([
			{ tourId: 1, number: 4, name: 'Only Imaginary Bay' }
		]);
		expect(db.select().from(topics).all()).toEqual([
			expect.objectContaining({
				tourId: 1,
				sectionNumber: 4,
				position: 1,
				name: 'Only Sample Beach'
			})
		]);
		close();
	});

	it('an empty Content file removes every Section, Topic and Field', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const before = snapshotOf(devFile(cwd));
		const file = writeContent(cwd, { sections: [] });

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(0);
		expect(stdout).toContain('Persisted 0 sections, 0 topics and 0 milestones.');
		const { db, close } = openDatabase(devFile(cwd));
		expect(db.select().from(sections).all()).toEqual([]);
		expect(db.select().from(topics).all()).toEqual([]);
		expect(db.select().from(milestones).all()).toEqual([]);
		expect(db.select().from(milestoneFields).all()).toEqual([]);
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual(before.accounts);
		expect(db.select().from(inviteAttempts).all()).toEqual(before.attempts);
		close();
	});

	it('resets every Field State while keeping accounts and invite attempts', () => {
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

	it('upserts a Tour by alias and renames it in place when only the display name changes', () => {
		const cwd = tempDir();
		provisionSchema(cwd);
		const first = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-ALPHA',
				name: 'Alpha Tour',
				sections: [
					{
						number: 1,
						name: 'Alpha One',
						topics: [
							contentTopic('Alpha Topic', {
								side: 'left',
								fields: { what: { text: 'Alpha fact.' } }
							})
						]
					}
				]
			},
			'first.yaml'
		);
		expect(runPersist(cwd, ['--dev', '--file', first]).status).toBe(0);

		const setup = openDatabase(devFile(cwd));
		const tour = tourByAlias(setup.db, 'TOUR-ALPHA');
		const topic = firstTopicOf(setup.db, tour.id);
		const accountId = addAccount(setup.db, 7501, 'Alpha learner');
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: firstMilestoneOf(setup.db, topic.id).id,
			gradedAt: 1,
			states: { what: 'learned' }
		});
		setup.close();

		const second = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-ALPHA',
				name: 'Alpha Renamed',
				sections: [
					{
						number: 1,
						name: 'Alpha Renamed Section',
						topics: [contentTopic('Renamed Topic')]
					}
				]
			},
			'second.yaml'
		);
		const { status, stdout } = runPersist(cwd, ['--dev', '--file', second]);

		expect(status).toBe(0);
		expect(stdout).toContain('Tour "Alpha Renamed" (TOUR-ALPHA)');
		const after = openDatabase(devFile(cwd));
		expect(after.db.select().from(tours).all()).toEqual([
			{ id: tour.id, alias: 'TOUR-ALPHA', name: 'Alpha Renamed', adminTouched: false }
		]);
		expect(sectionsOf(after.db, tour.id)).toEqual([
			{ tourId: tour.id, number: 1, name: 'Alpha Renamed Section' }
		]);
		expect(topicsOf(after.db, tour.id)).toEqual([
			expect.objectContaining({
				tourId: tour.id,
				sectionNumber: 1,
				name: 'Renamed Topic'
			})
		]);
		expect(after.db.select().from(fieldStates).all()).toEqual([]);
		expect(after.db.select().from(accounts).all()).toHaveLength(1);
		after.close();
	});

	it('creates a new Tour when the alias changes, leaving the old Tour and unrelated data intact', () => {
		const cwd = tempDir();
		provisionSchema(cwd);
		const fileA = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-A',
				name: 'Tour A',
				sections: [
					{
						number: 1,
						name: 'A Section',
						topics: [
							contentTopic('A Topic', {
								side: 'left',
								fields: { what: { text: 'A fact.' } }
							})
						]
					}
				]
			},
			'tour-a.yaml'
		);
		expect(runPersist(cwd, ['--dev', '--file', fileA]).status).toBe(0);

		const setup = openDatabase(devFile(cwd));
		const tourA = tourByAlias(setup.db, 'TOUR-A');
		const topicA = firstTopicOf(setup.db, tourA.id);
		const accountId = addAccount(setup.db, 7601, 'Tour A learner');
		setup.db.insert(inviteAttempts).values({ telegramId: 7699, attemptedAt: 1 }).run();
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: firstMilestoneOf(setup.db, topicA.id).id,
			gradedAt: 5,
			states: { what: 'learned', when: 'unlearned' }
		});
		addQuizProgress(setup.db, accountId);
		setup.close();
		const before = snapshotOf(devFile(cwd));

		const fileB = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-B',
				name: 'Tour B',
				sections: [
					{
						number: 1,
						name: 'B Section',
						topics: [contentTopic('B Topic', { side: 'right' })]
					}
				]
			},
			'tour-b.yaml'
		);
		expect(runPersist(cwd, ['--dev', '--file', fileB]).status).toBe(0);

		const after = openDatabase(devFile(cwd));
		const tourB = tourByAlias(after.db, 'TOUR-B');
		expect(tourB.id).not.toBe(tourA.id);
		expect(after.db.select().from(tours).orderBy(tours.id).all()).toEqual([
			{ id: tourA.id, alias: 'TOUR-A', name: 'Tour A', adminTouched: false },
			{ id: tourB.id, alias: 'TOUR-B', name: 'Tour B', adminTouched: false }
		]);
		expect(sectionsOf(after.db, tourA.id)).toEqual(
			before.sections.filter((section) => section.tourId === tourA.id)
		);
		expect(topicsOf(after.db, tourA.id)).toEqual(
			before.topics.filter((topic) => topic.tourId === tourA.id)
		);
		const milestoneA = firstMilestoneOf(after.db, topicA.id);
		expect(
			after.db
				.select()
				.from(milestoneFields)
				.where(eq(milestoneFields.milestoneId, milestoneA.id))
				.all()
		).toEqual(before.fields.filter((field) => field.milestoneId === milestoneA.id));
		expect(
			after.db
				.select()
				.from(fieldStates)
				.where(eq(fieldStates.milestoneId, milestoneA.id))
				.all()
		).toEqual(before.states);
		expect(sectionsOf(after.db, tourB.id)).toEqual([
			{ tourId: tourB.id, number: 1, name: 'B Section' }
		]);
		expect(topicsOf(after.db, tourB.id)).toEqual([
			expect.objectContaining({
				tourId: tourB.id,
				sectionNumber: 1,
				name: 'B Topic',
				side: 'right'
			})
		]);
		expect(after.db.select().from(accounts).all()).toEqual(before.accounts);
		expect(after.db.select().from(inviteAttempts).all()).toEqual(before.attempts);
		expect(after.db.select().from(quizzes).all()).toEqual(before.quizzes);
		expect(after.db.select().from(quizQuestions).all()).toEqual(before.quizQuestions);
		expect(after.db.select().from(quizOptions).all()).toEqual(before.quizOptions);
		expect(after.db.select().from(blindRuns).all()).toEqual(before.blindRuns);
		expect(after.db.select().from(blindReplyChoices).all()).toEqual(before.blindReplies);
		after.close();
	});

	it('re-persisting one Tour resets only its progress and leaves another Tour intact', () => {
		const cwd = tempDir();
		provisionSchema(cwd);
		const fileA = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-A',
				name: 'Tour A',
				sections: [
					{
						number: 1,
						name: 'A Section',
						topics: [
							contentTopic('A Topic', {
								milestones: [
									contentMilestone('A First', { what: { text: 'A fact.' } }),
									contentMilestone('A Second')
								]
							})
						]
					}
				]
			},
			'tour-a.yaml'
		);
		const fileB = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-B',
				name: 'Tour B',
				sections: [
					{
						number: 1,
						name: 'B Section',
						topics: [contentTopic('B Topic', { fields: { what: { text: 'B fact.' } } })]
					}
				]
			},
			'tour-b.yaml'
		);
		expect(runPersist(cwd, ['--dev', '--file', fileA]).status).toBe(0);
		expect(runPersist(cwd, ['--dev', '--file', fileB]).status).toBe(0);

		const setup = openDatabase(devFile(cwd));
		const tourA = tourByAlias(setup.db, 'TOUR-A');
		const tourB = tourByAlias(setup.db, 'TOUR-B');
		const topicA = firstTopicOf(setup.db, tourA.id);
		const topicB = firstTopicOf(setup.db, tourB.id);
		const milestonesA = milestonesOfTopic(setup.db, topicA.id);
		const milestoneB = firstMilestoneOf(setup.db, topicB.id);
		const accountId = addAccount(setup.db, 7701, 'Both tours');
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: milestonesA[0].id,
			gradedAt: 1,
			states: { what: 'learned', when: 'learned' }
		});
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: milestonesA[1].id,
			gradedAt: 1,
			states: { where: 'unlearned' }
		});
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: milestoneB.id,
			gradedAt: 2,
			states: { what: 'unlearned', when: 'unlearned' }
		});
		setup.close();
		const before = snapshotOf(devFile(cwd));

		const replacement = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-A',
				name: 'Tour A',
				sections: [
					{
						number: 2,
						name: 'A Replaced',
						topics: [contentTopic('A New Topic')]
					}
				]
			},
			'tour-a-replacement.yaml'
		);
		expect(runPersist(cwd, ['--dev', '--file', replacement]).status).toBe(0);

		const after = openDatabase(devFile(cwd));
		expect(sectionsOf(after.db, tourA.id)).toEqual([
			{ tourId: tourA.id, number: 2, name: 'A Replaced' }
		]);
		expect(topicsOf(after.db, tourA.id)).toEqual([
			expect.objectContaining({ tourId: tourA.id, sectionNumber: 2, name: 'A New Topic' })
		]);
		expect(after.db.select().from(milestones).where(eq(milestones.topicId, topicA.id)).all()).toEqual(
			[]
		);
		const newTopicA = topicsOf(after.db, tourA.id)[0];
		expect(milestonesOfTopic(after.db, newTopicA.id).map((milestone) => milestone.name)).toEqual(
			['Overview']
		);
		expect(sectionsOf(after.db, tourB.id)).toEqual(
			before.sections.filter((section) => section.tourId === tourB.id)
		);
		expect(topicsOf(after.db, tourB.id)).toEqual(
			before.topics.filter((topic) => topic.tourId === tourB.id)
		);
		expect(
			after.db
				.select()
				.from(milestoneFields)
				.where(eq(milestoneFields.milestoneId, milestoneB.id))
				.all()
		).toEqual(before.fields.filter((field) => field.milestoneId === milestoneB.id));
		expect(after.db.select().from(fieldStates).all()).toEqual(
			before.states.filter((state) => state.milestoneId === milestoneB.id)
		);
		after.close();
	});

	it('an empty Content file clears only the named Tour and leaves other Tours intact', () => {
		const cwd = tempDir();
		provisionSchema(cwd);
		const fileA = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-A',
				name: 'Tour A',
				sections: [
					{ number: 1, name: 'A Section', topics: [contentTopic('A Topic')] }
				]
			},
			'tour-a.yaml'
		);
		const fileB = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-B',
				name: 'Tour B',
				sections: [
					{
						number: 1,
						name: 'B Section',
						topics: [contentTopic('B Topic', { fields: { what: { text: 'B fact.' } } })]
					}
				]
			},
			'tour-b.yaml'
		);
		expect(runPersist(cwd, ['--dev', '--file', fileA]).status).toBe(0);
		expect(runPersist(cwd, ['--dev', '--file', fileB]).status).toBe(0);

		const setup = openDatabase(devFile(cwd));
		const tourA = tourByAlias(setup.db, 'TOUR-A');
		const tourB = tourByAlias(setup.db, 'TOUR-B');
		const topicB = firstTopicOf(setup.db, tourB.id);
		const milestoneB = firstMilestoneOf(setup.db, topicB.id);
		const accountId = addAccount(setup.db, 7801, 'Keep B progress');
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: milestoneB.id,
			gradedAt: 1,
			states: { what: 'learned' }
		});
		setup.close();
		const before = snapshotOf(devFile(cwd));

		const emptyA = writeContent(
			cwd,
			{ tour_alias: 'TOUR-A', name: 'Tour A', sections: [] },
			'tour-a-empty.yaml'
		);
		expect(runPersist(cwd, ['--dev', '--file', emptyA]).status).toBe(0);

		const after = openDatabase(devFile(cwd));
		expect(after.db.select().from(tours).orderBy(tours.id).all()).toEqual([
			{ id: tourA.id, alias: 'TOUR-A', name: 'Tour A', adminTouched: false },
			{ id: tourB.id, alias: 'TOUR-B', name: 'Tour B', adminTouched: false }
		]);
		expect(sectionsOf(after.db, tourA.id)).toEqual([]);
		expect(topicsOf(after.db, tourA.id)).toEqual([]);
		expect(sectionsOf(after.db, tourB.id)).toEqual(
			before.sections.filter((section) => section.tourId === tourB.id)
		);
		expect(topicsOf(after.db, tourB.id)).toEqual(
			before.topics.filter((topic) => topic.tourId === tourB.id)
		);
		expect(after.db.select().from(fieldStates).all()).toEqual(
			before.states.filter((state) => state.milestoneId === milestoneB.id)
		);
		after.close();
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
					topics: [
						contentTopic('Only Sample Beach', {
							side: 'left',
							fields: {
								what: { text: 'A replacement fictional beach.' },
								why: { notApplicable: true }
							}
						}),
						contentTopic('Second Sample Tower')
					]
				}
			]
		});
	}

	it('shows exact database and Content-file counts and proceeds on the typed word prod', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));
		const file = replacementContent(cwd);

		const { status, stdout } = await runPersistTty(cwd, ['--prod', '--file', file], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Tour "HARTCO-2026" \(HARTCO-2026\)/);
		expect(stdout).toMatch(/Field States to destroy: 4 \(2 learned, 2 unlearned\)/);
		expect(stdout).toMatch(/Sections stored: 5; 4 absent from the Content file and deleted/);
		expect(stdout).toMatch(/Topics stored and replaced: 8/);
		expect(stdout).toMatch(/Milestones stored and replaced: 9/);
		expect(stdout).toMatch(/Fields stored and replaced: 54/);
		expect(stdout).toMatch(
			/Content file: Sections 1, Topics 2, Milestones 2; Fields: 1 authored, 1 not applicable, 10 unwritten/
		);
		expect(stdout).not.toMatch(/group/i);
		expect(stdout).not.toContain('Admin-touched Tour');
		expect(stdout).toMatch(/Type "prod" to proceed/);

		const { db, close } = openDatabase(prodFile(cwd));
		expect(db.select().from(sections).all()).toEqual([
			{ tourId: 1, number: 1, name: 'Only Imaginary Bay' }
		]);
		expect(db.select().from(topics).all()).toHaveLength(2);
		expect(db.select().from(fieldStates).all()).toEqual([]);
		expect(db.select().from(accounts).all()).toEqual(before.accounts);
		close();
	});

	it('a wrong answer aborts nonzero with nothing written', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));
		const file = replacementContent(cwd);

		const { status, stdout, stderr } = await runPersistTty(cwd, ['--prod', '--file', file], {
			stdin: 'yes\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Type "prod" to proceed/);
		expect(`${stdout}${stderr}`).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('EOF in an interactive terminal aborts nonzero with nothing written', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));
		const file = replacementContent(cwd);

		const { status, stdout, stderr } = await runPersistTty(cwd, ['--prod', '--file', file], {
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Field States to destroy: 4/);
		expect(stdout).toMatch(/Type "prod" to proceed/);
		expect(`${stdout}${stderr}`).toMatch(/[Aa]borted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);
	});

	it('non-interactive input aborts nonzero even when it contains prod', () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		const before = snapshotOf(prodFile(cwd));
		const file = replacementContent(cwd);

		const { status, stdout, stderr } = runPersist(cwd, ['--prod', '--file', file], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(1);
		expect(stdout).toMatch(/Field States to destroy: 4/);
		expect(stdout).toMatch(/Milestones stored and replaced: 9/);
		expect(stdout).toMatch(/interactive terminal/i);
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
		expect(stdout).not.toContain('Admin-touched Tour');
		expect(snapshotOf(devFile(cwd)).states).toEqual([]);
		expect(snapshotOf(devFile(cwd)).accounts).toEqual(before.accounts);
	});

	it('names the target Tour and reports destruction counts scoped to that Tour only', async () => {
		const cwd = tempDir();
		const fileA = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-A',
				name: 'Alpha Tour',
				sections: [
					{
						number: 1,
						name: 'A One',
						topics: [contentTopic('A Topic 1'), contentTopic('A Topic 2')]
					},
					{ number: 2, name: 'A Two', topics: [contentTopic('A Topic 3')] }
				]
			},
			'tour-a.yaml'
		);
		const fileB = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-B',
				name: 'Beta Tour',
				sections: [
					{
						number: 1,
						name: 'B One',
						topics: [contentTopic('B Topic', { fields: { what: { text: 'Beta fact.' } } })]
					}
				]
			},
			'tour-b.yaml'
		);
		persistFileContent(prodFile(cwd), fileA);
		persistFileContent(prodFile(cwd), fileB);

		const setup = openDatabase(prodFile(cwd));
		const tourA = tourByAlias(setup.db, 'TOUR-A');
		const tourB = tourByAlias(setup.db, 'TOUR-B');
		const topicsA = topicsOf(setup.db, tourA.id);
		const topicB = firstTopicOf(setup.db, tourB.id);
		const milestoneB = firstMilestoneOf(setup.db, topicB.id);
		const accountId = addAccount(setup.db, 7901, 'Scoped learner');
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: firstMilestoneOf(setup.db, topicsA[0].id).id,
			gradedAt: 1,
			states: { what: 'learned', when: 'unlearned' }
		});
		writeMilestoneFieldStates(setup.db, {
			accountId,
			milestoneId: milestoneB.id,
			gradedAt: 2,
			states: { what: 'learned', when: 'learned', where: 'unlearned', why: 'unlearned' }
		});
		setup.close();
		const before = snapshotOf(prodFile(cwd));

		const replacement = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-A',
				name: 'Alpha Renamed',
				sections: [
					{ number: 1, name: 'Alpha New', topics: [contentTopic('New Topic')] }
				]
			},
			'tour-a-replacement.yaml'
		);
		const { status, stdout } = await runPersistTty(cwd, ['--prod', '--file', replacement], {
			stdin: 'prod\n',
			env: prodEnv(cwd)
		});

		expect(status).toBe(0);
		expect(stdout).toMatch(/Tour "Alpha Renamed" \(TOUR-A\)/);
		expect(stdout).toMatch(/Field States to destroy: 2 \(1 learned, 1 unlearned\)/);
		expect(stdout).toMatch(/Sections stored: 2; 1 absent from the Content file and deleted/);
		expect(stdout).toMatch(/Topics stored and replaced: 3/);
		expect(stdout).toMatch(/Milestones stored and replaced: 3/);
		expect(stdout).toMatch(/Fields stored and replaced: 18/);
		expect(stdout).not.toContain('TOUR-B');
		expect(stdout).not.toContain('Beta Tour');

		const after = openDatabase(prodFile(cwd));
		expect(after.db.select().from(tours).orderBy(tours.id).all()).toEqual([
			{ id: tourA.id, alias: 'TOUR-A', name: 'Alpha Renamed', adminTouched: false },
			{ id: tourB.id, alias: 'TOUR-B', name: 'Beta Tour', adminTouched: false }
		]);
		expect(sectionsOf(after.db, tourA.id)).toEqual([
			{ tourId: tourA.id, number: 1, name: 'Alpha New' }
		]);
		expect(sectionsOf(after.db, tourB.id)).toEqual(
			before.sections.filter((section) => section.tourId === tourB.id)
		);
		expect(topicsOf(after.db, tourB.id)).toEqual(
			before.topics.filter((topic) => topic.tourId === tourB.id)
		);
		expect(after.db.select().from(fieldStates).all()).toEqual(
			before.states.filter((state) => state.milestoneId === milestoneB.id)
		);
		expect(after.db.select().from(accounts).all()).toEqual(before.accounts);
		after.close();
	});
});

describe('tour:persist Admin-touched guard', () => {
	it('dev flagged Tour aborts with wrong alias, EOF and non-interactive input without writing', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		setAdminTouched(devFile(cwd), 'HARTCO-2026');
		const before = snapshotOf(devFile(cwd));

		const noStdin = runPersist(cwd, ['--dev', '--file', FIXTURE]);
		expect(noStdin.status).toBe(1);
		expect(noStdin.stdout).toContain('Admin-touched Tour');
		expect(noStdin.stdout).toContain('HARTCO-2026');
		expect(noStdin.stderr).toMatch(/Aborted/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);

		const nonTty = runPersist(cwd, ['--dev', '--file', FIXTURE], {
			stdin: 'HARTCO-2026\n'
		});
		expect(nonTty.status).toBe(1);
		expect(nonTty.stdout).toContain('interactive terminal');
		expect(nonTty.stderr).toMatch(/Aborted/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);

		for (const answer of ['hartco-2026\n', 'HARTCO-2026-extra\n', '\n']) {
			const wrong = await runPersistTty(cwd, ['--dev', '--file', FIXTURE], {
				stdin: answer
			});
			expect(wrong.status, answer).toBe(1);
			expect(wrong.stdout).toContain('HARTCO-2026');
			expect(`${wrong.stdout}${wrong.stderr}`).toMatch(/Aborted/);
			expect(snapshotOf(devFile(cwd))).toEqual(before);
		}

		const eof = await runPersistTty(cwd, ['--dev', '--file', FIXTURE]);
		expect(eof.status).toBe(1);
		expect(`${eof.stdout}${eof.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('dev flagged Tour confirmed with the exact Tour Alias replaces only it, resets only its progress and clears its flag', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		const fileB = writeContent(
			cwd,
			{
				tour_alias: 'TOUR-B',
				name: 'Beta Tour',
				sections: [
					{
						number: 1,
						name: 'Beta Waterfront',
						topics: [
							contentTopic('Beta Pier', {
								side: 'right',
								fields: { what: { text: 'A fictional second-Tour pier.' } }
							})
						]
					}
				]
			},
			'tour-b.yaml'
		);
		persistFileContent(devFile(cwd), fileB);

		const setup = openDatabase(devFile(cwd));
		const tourA = tourByAlias(setup.db, 'HARTCO-2026');
		const tourB = tourByAlias(setup.db, 'TOUR-B');
		const topicB = firstTopicOf(setup.db, tourB.id);
		const milestoneB = firstMilestoneOf(setup.db, topicB.id);
		const learner = setup.db
			.select()
			.from(accounts)
			.where(eq(accounts.telegramId, 9100))
			.get();
		if (!learner) throw new Error('Fixture learner is missing.');
		writeMilestoneFieldStates(setup.db, {
			accountId: learner.id,
			milestoneId: milestoneB.id,
			gradedAt: 3,
			states: { what: 'learned', when: 'unlearned' }
		});
		addQuizProgress(setup.db, learner.id);
		setup.db.update(tours).set({ adminTouched: true }).where(eq(tours.id, tourA.id)).run();
		setup.db.update(tours).set({ adminTouched: true }).where(eq(tours.id, tourB.id)).run();
		setup.close();
		const before = snapshotOf(devFile(cwd));
		expect(before.states).toHaveLength(6);
		expect(before.tours.every((tour) => tour.adminTouched)).toBe(true);

		const replacement = writeContent(
			cwd,
			{
				name: 'HARTCO Replaced',
				sections: [
					{
						number: 2,
						name: 'Replacement Bay',
						topics: [
							contentTopic('Replacement Pier', {
								side: 'right',
								milestones: [
									contentMilestone('Built', {
										what: { text: 'A replacement fictional pier.' },
										why: { notApplicable: true }
									}),
									contentMilestone('Reopened')
								]
							}),
							contentTopic('Replacement Tower', {
								side: 'left',
								fields: { what: { text: 'A replacement fictional tower.' } }
							})
						]
					}
				]
			},
			'hartco-replacement.yaml'
		);

		const { status, stdout, stderr } = await runPersistTty(
			cwd,
			['--dev', '--file', replacement],
			{ stdin: 'HARTCO-2026\n' }
		);

		expect(status).toBe(0);
		expect(stderr).toBe('');
		expect(stdout).toContain('Admin-touched Tour');
		expect(stdout).toContain('WARNING: "HARTCO Replaced" (HARTCO-2026) is an Admin-touched Tour.');
		expect(stdout).not.toContain('Type "prod" to proceed');
		expect(stdout).toContain('Tour "HARTCO Replaced" (HARTCO-2026)');
		expect(stdout).toContain('Persisted 1 sections, 2 topics and 3 milestones.');
		expect(stdout).toContain('Fields: 2 authored, 1 marked not applicable, 15 unwritten.');
		expect(stdout).toContain(
			'Reset 4 Field State(s); Accounts, invite attempts, other Tours, Quizzes and quiz progress were kept.'
		);

		const after = openDatabase(devFile(cwd));
		expect(after.db.select().from(tours).orderBy(tours.id).all()).toEqual([
			{ id: tourA.id, alias: 'HARTCO-2026', name: 'HARTCO Replaced', adminTouched: false },
			{ id: tourB.id, alias: 'TOUR-B', name: 'Beta Tour', adminTouched: true }
		]);
		expect(sectionsOf(after.db, tourA.id)).toEqual([
			{ tourId: tourA.id, number: 2, name: 'Replacement Bay' }
		]);
		const replacementTopics = topicsOf(after.db, tourA.id);
		expect(replacementTopics.map((topic) => [topic.position, topic.name, topic.side])).toEqual([
			[1, 'Replacement Pier', 'right'],
			[2, 'Replacement Tower', 'left']
		]);
		const replacementMilestones = milestonesOfTopic(after.db, replacementTopics[0].id);
		expect(replacementMilestones.map((milestone) => milestone.name)).toEqual([
			'Built',
			'Reopened'
		]);
		const builtFields = fieldsOfMilestone(after.db, replacementMilestones[0].id);
		expect(builtFields.find((field) => field.key === 'what')).toEqual(
			expect.objectContaining({ text: 'A replacement fictional pier.', notApplicable: false })
		);
		expect(builtFields.find((field) => field.key === 'why')).toEqual(
			expect.objectContaining({ text: '', notApplicable: true })
		);
		expect(after.db.select().from(fieldStates).all()).toEqual(
			before.states.filter((state) => state.milestoneId === milestoneB.id)
		);
		expect(sectionsOf(after.db, tourB.id)).toEqual(
			before.sections.filter((section) => section.tourId === tourB.id)
		);
		expect(topicsOf(after.db, tourB.id)).toEqual(
			before.topics.filter((topic) => topic.tourId === tourB.id)
		);
		expect(after.db.select().from(accounts).all()).toEqual(before.accounts);
		expect(after.db.select().from(inviteAttempts).all()).toEqual(before.attempts);
		expect(after.db.select().from(quizzes).all()).toEqual(before.quizzes);
		expect(after.db.select().from(quizQuestions).all()).toEqual(before.quizQuestions);
		expect(after.db.select().from(quizOptions).all()).toEqual(before.quizOptions);
		expect(after.db.select().from(blindRuns).all()).toEqual(before.blindRuns);
		expect(after.db.select().from(blindReplyChoices).all()).toEqual(before.blindReplies);
		after.close();
	});

	it('a failed confirmed persist rolls back the Admin-touched clear and every other change', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd);
		setAdminTouched(devFile(cwd), 'HARTCO-2026');
		const { db, close } = openDatabase(devFile(cwd));
		try {
			db.run(
				sql.raw(
					"CREATE TRIGGER fail_topic_insert BEFORE INSERT ON topics " +
						"BEGIN SELECT RAISE(ABORT, 'forced persist failure'); END"
				)
			);
		} finally {
			close();
		}
		const before = snapshotOf(devFile(cwd));

		const result = await runPersistTty(cwd, ['--dev', '--file', FIXTURE], {
			stdin: 'HARTCO-2026\n'
		});

		expect(result.status).toBe(1);
		expect(`${result.stdout}${result.stderr}`).toContain('forced persist failure');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
		const after = openDatabase(devFile(cwd));
		try {
			expect(tourByAlias(after.db, 'HARTCO-2026').adminTouched).toBe(true);
		} finally {
			after.close();
		}
	});

	it('prod flagged Tour requires the exact Tour Alias and prod in an interactive terminal before writing', async () => {
		const cwd = tempDir();
		provisionWalkedState(cwd, prodFile(cwd));
		setAdminTouched(prodFile(cwd), 'HARTCO-2026');
		const before = snapshotOf(prodFile(cwd));

		const changedFile = writeContent(
			cwd,
			{
				name: 'Prod Guard Replacement',
				sections: [
					{
						number: 1,
						name: 'Prod Guard Bay',
						topics: [contentTopic('Prod Guard Pier')]
					}
				]
			},
			'flagged-prod.yaml'
		);

		const aliasOnly = await runPersistTty(
			cwd,
			['--prod', '--file', changedFile],
			{ stdin: 'HARTCO-2026\n', env: prodEnv(cwd) }
		);
		expect(aliasOnly.status).toBe(1);
		expect(aliasOnly.stdout).toMatch(/Field States to destroy: 4 \(2 learned, 2 unlearned\)/);
		expect(aliasOnly.stdout).toMatch(/Milestones stored and replaced: 9/);
		expect(`${aliasOnly.stdout}${aliasOnly.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		for (const [label, stdin] of [
			['prod only', 'prod\n'],
			['wrong alias then prod', 'wrong-alias\nprod\n'],
			['alias then wrong prod', 'HARTCO-2026\nyes\n'],
			['lowercase alias then prod', 'hartco-2026\nprod\n']
		] as const) {
			const wrong = await runPersistTty(
				cwd,
				['--prod', '--file', changedFile],
				{ stdin, env: prodEnv(cwd) }
			);
			expect(wrong.status, label).toBe(1);
			expect(`${wrong.stdout}${wrong.stderr}`).toMatch(/Aborted/);
			expect(snapshotOf(prodFile(cwd)), label).toEqual(before);
		}

		const nonTty = runPersist(cwd, ['--prod', '--file', changedFile], {
			stdin: 'HARTCO-2026\nprod\n',
			env: prodEnv(cwd)
		});
		expect(nonTty.status).toBe(1);
		expect(nonTty.stdout).toContain('interactive terminal');
		expect(nonTty.stderr).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		const eof = await runPersistTty(cwd, ['--prod', '--file', changedFile], {
			env: prodEnv(cwd)
		});
		expect(eof.status).toBe(1);
		expect(eof.stdout).toMatch(/Field States to destroy: 4/);
		expect(`${eof.stdout}${eof.stderr}`).toMatch(/Aborted/);
		expect(snapshotOf(prodFile(cwd))).toEqual(before);

		const confirmations = [
			{ stdin: 'prod\nHARTCO-2026\n', name: 'Prod Guard Replacement' },
			{ stdin: 'HARTCO-2026\nprod\n', name: 'Prod Guard Replacement Again' }
		] as const;
		for (const [index, { stdin, name }] of confirmations.entries()) {
			setAdminTouched(prodFile(cwd), 'HARTCO-2026');
			const confirmationFile = writeContent(
				cwd,
				{
					name,
					sections: [
						{
							number: 1,
							name: 'Prod Guard Bay',
							topics: [contentTopic('Prod Guard Pier')]
						}
					]
				},
				`confirmed-prod-${index}.yaml`
			);
			const confirmed = await runPersistTty(
				cwd,
				['--prod', '--file', confirmationFile],
				{ stdin, env: prodEnv(cwd) }
			);
			expect(confirmed.status, stdin).toBe(0);
			expect(confirmed.stdout).toContain('Admin-touched Tour');
			expect(confirmed.stdout).toMatch(
				/Content file: Sections 1, Topics 1, Milestones 1; Fields: 0 authored, 0 not applicable, 6 unwritten/
			);
			expect(confirmed.stdout).toContain(`Tour "${name}" (HARTCO-2026)`);
			expect(confirmed.stdout).toContain('Persisted 1 sections, 1 topics and 1 milestones.');

			const after = openDatabase(prodFile(cwd));
			try {
				const updated = tourByAlias(after.db, 'HARTCO-2026');
				expect(updated.name).toBe(name);
				expect(updated.adminTouched).toBe(false);
				expect(after.db.select().from(fieldStates).all()).toEqual([]);
			} finally {
				after.close();
			}
		}
	});
});

describe('tour:persist prerequisites leave everything untouched', () => {
	it('a missing Content file fails nonzero and points at Content YAML validation and tour:persist', () => {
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
		expect(stderr).toContain('docs/content-format.md');
		expect(stderr).toContain('tour:persist');
		expect(stderr).not.toContain('tour:parse');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('an invalid Content file fails nonzero and points at Content YAML validation and tour:persist', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const before = snapshotOf(devFile(cwd));
		const file = join(cwd, 'invalid.yaml');
		writeFileSync(
			file,
			'tour_alias: HARTCO-2026\nname: HARTCO-2026\nsections:\n  - number: 1\n    name: One\n  - number: 1\n    name: Two\n'
		);

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid content file');
		expect(stderr).toContain('duplicate section number');
		expect(stderr).toContain('docs/content-format.md');
		expect(stderr).toContain('tour:persist');
		expect(stderr).not.toContain('tour:parse');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('accepts and ignores superset keys at every object level when persisting', () => {
		const cwd = tempDir();
		provisionSchema(cwd);
		const file = writeContent(cwd, {
			source: { snapshot: 'research' },
			sections: [
				{
					number: 1,
					name: 'One',
					group: 'A',
					topics: [
						{
							name: 'Topic',
							side: 'left',
							fields: { what: { text: 'Ignored legacy block.' } },
							extra_topic: true,
							milestones: [
								{
									name: 'Milestone',
									extra_milestone: 'ignored',
									fields: {
										what: { text: 'Fact.', extra_entry: 1 },
										when: {},
										where: {},
										why: {},
										who: {},
										how: {},
										whatt: { text: 'Typo superset key.' }
									}
								}
							]
						}
					]
				}
			]
		});

		const { status, stdout } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(0);
		expect(stdout).toContain('Persisted 1 sections, 1 topics and 1 milestones.');
		const { db, close } = openDatabase(devFile(cwd));
		const tour = tourByAlias(db, 'HARTCO-2026');
		const topic = firstTopicOf(db, tour.id);
		expect(topic).toMatchObject({ name: 'Topic', side: 'left' });
		const milestone = firstMilestoneOf(db, topic.id);
		expect(milestone).toMatchObject({ position: 1, name: 'Milestone' });
		expect(
			fieldsOfMilestone(db, milestone.id).find((field) => field.key === 'what')?.text
		).toBe('Fact.');
		close();
	});

	it('rejects missing Milestones and missing Field keys in one pass, naming every path', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const before = snapshotOf(devFile(cwd));
		const file = writeContent(cwd, {
			sections: [
				{
					number: 1,
					name: 'One',
					topics: [
						{ name: 'Missing Milestones' },
						{
							name: 'Missing Fields',
							milestones: [
								{
									name: 'First',
									fields: { what: { text: 'Fact.' }, when: {} }
								},
								{
									name: 'Second',
									fields: { where: {} }
								}
							]
						}
					]
				}
			]
		});

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid content file');
		for (const path of [
			'sections.0.topics.0.milestones',
			'sections.0.topics.1.milestones.0.fields.where',
			'sections.0.topics.1.milestones.0.fields.how',
			'sections.0.topics.1.milestones.1.fields.what',
			'sections.0.topics.1.milestones.1.fields.when'
		]) {
			expect(stderr, path).toContain(path);
		}
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('rejects a Content file missing its Tour header and leaves the database untouched', () => {
		const cwd = tempDir();
		provisionFixture(cwd);
		const before = snapshotOf(devFile(cwd));
		const file = join(cwd, 'legacy.yaml');
		writeFileSync(file, 'sections: [{ number: 1, name: One }]\n');

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid content file');
		expect(stderr).toContain('tour_alias');
		expect(stderr).toContain('name');
		expect(stderr).toContain('docs/content-format.md');
		expect(stderr).toContain('tour:persist');
		expect(stderr).not.toContain('tour:parse');
		expect(snapshotOf(devFile(cwd))).toEqual(before);
	});

	it('succeeds on a migrated schema with no seed rows', () => {
		const cwd = tempDir();
		openDatabase(devFile(cwd)).close();
		const file = writeContent(cwd, { sections: [{ number: 1, name: 'One' }] });

		const { status } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(0);
		const opened = openDatabase(devFile(cwd));
		expect(opened.db.select().from(tours).all()).toEqual([
			{ id: 1, alias: 'HARTCO-2026', name: 'HARTCO-2026', adminTouched: false }
		]);
		expect(opened.db.select().from(sections).all()).toEqual([
			{ tourId: 1, number: 1, name: 'One' }
		]);
		opened.close();
	});

	it('an uninitialized database fails without creating a file and points at db:init', () => {
		const cwd = tempDir();
		const file = writeContent(cwd, { sections: [{ number: 1, name: 'One' }] });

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
		const file = writeContent(cwd, { sections: [{ number: 1, name: 'One' }] });

		const { status, stderr } = runPersist(cwd, ['--dev', '--file', file]);

		expect(status).toBe(1);
		expect(stderr).toContain('schema is incomplete');
		expect(stderr).toContain('db:init');
		expect(readFileSync(devFile(cwd))).toEqual(before);
	});
});
