import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	buildRun,
	selectedSectionNumbers,
	stepRun,
	type HomeResponse,
	type Run,
	type RunSectionInput,
	type TourRunKind
} from '@susanin/shared';
import { accounts, milestoneFields, milestones, topics } from '../src/db/schema';
import { writeMilestoneFieldStates } from '../src/store/field-states';
import {
	cookieForLearner,
	createTestApi,
	getHome,
	milestoneIn,
	tourIdFor,
	type TestApi
} from './helpers';

async function runFor(api: TestApi, cookie: string, kind: TourRunKind): Promise<Run> {
	const response = await api.app.request(`/api/tours/HARTCO-2026/runs/${kind}`, {
		headers: { cookie }
	});
	expect(response.status).toBe(200);
	return (await response.json()) as Run;
}

describe('whole-Tour runs over HTTP', () => {
	it('walks every filled section in ascending order, continuing across boundaries', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8101);

		const run = await runFor(api, cookie, 'learn-new');

		expect(run.kind).toBe('learn-new');
		expect(run.cards.map((card) => card.section.number)).toEqual([1, 1, 1, 2, 2, 3, 4, 5]);
		expect(run.cards[0].name).toBe('Sample Ferry Pier');
		expect(run.cards[0].section).toEqual({ number: 1, name: 'Example Waterfront' });
		expect(run.cards[0].topicCount).toBe(3);
		expect(run.cards[5].section).toEqual({ number: 3, name: 'Made-up Hillside' });
		expect(run.cards[5].topicCount).toBe(1);
		api.close();
	});

	it('selects every section with an unlearned field and walks them whole across the Tour', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8102);
		const accountId = api.db.select({ id: accounts.id }).from(accounts).get()!.id;

		writeMilestoneFieldStates(api.db, {
			accountId,
			milestoneId: milestoneIn(api, 3, 1).id,
			gradedAt: api.config.now(),
			states: { what: 'unlearned' }
		});
		writeMilestoneFieldStates(api.db, {
			accountId,
			milestoneId: milestoneIn(api, 4, 1).id,
			gradedAt: api.config.now(),
			states: { what: 'unlearned' }
		});
		// A section with only learned fields makes no gap.
		writeMilestoneFieldStates(api.db, {
			accountId,
			milestoneId: milestoneIn(api, 2, 2).id,
			gradedAt: api.config.now(),
			states: { what: 'learned' }
		});
		// A gap in the first section is part of Repeat too.
		writeMilestoneFieldStates(api.db, {
			accountId,
			milestoneId: milestoneIn(api, 1, 1).id,
			gradedAt: api.config.now(),
			states: { what: 'unlearned' }
		});

		const run = await runFor(api, cookie, 'repeat-gaps');

		expect(run.kind).toBe('repeat-gaps');
		expect(run.cards.map((card) => card.section.number)).toEqual([1, 1, 1, 3, 4]);
		api.close();
	});

	it('returns an empty run when nothing has an unlearned field', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8103);

		const run = await runFor(api, cookie, 'repeat-gaps');

		expect(run).toEqual({ kind: 'repeat-gaps', cards: [] });
		api.close();
	});

	it('derives home and Repeat gaps totals from authored Milestone Fields across siblings', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8105);
		const accountId = api.db.select({ id: accounts.id }).from(accounts).get()!.id;
		const topic = api.db
			.select()
			.from(topics)
			.where(and(eq(topics.tourId, tourIdFor(api)), eq(topics.sectionNumber, 1)))
			.orderBy(topics.position)
			.get();
		const sibling = api.db
			.select()
			.from(milestones)
			.where(and(eq(milestones.topicId, topic!.id), eq(milestones.position, 2)))
			.get();

		api.db
			.update(milestoneFields)
			.set({ text: 'A rebuilt pier.' })
			.where(
				and(
					eq(milestoneFields.milestoneId, sibling!.id),
					eq(milestoneFields.key, 'what')
				)
			)
			.run();
		writeMilestoneFieldStates(api.db, {
			accountId,
			milestoneId: sibling!.id,
			gradedAt: api.config.now(),
			states: { what: 'unlearned', when: 'unlearned' }
		});

		// An Unlearned state on an empty, non-authored field creates no gap.
		const emptyFieldMilestone = milestoneIn(api, 4, 1);
		writeMilestoneFieldStates(api.db, {
			accountId,
			milestoneId: emptyFieldMilestone.id,
			gradedAt: api.config.now(),
			states: { when: 'unlearned' }
		});

		const home = (await (await getHome(api, cookie)).json()) as HomeResponse;
		const sectionOne = home.sections.find((section) => section.number === 1);
		expect(sectionOne).toMatchObject({ learned: 0, unlearned: 1, untouched: 9 });

		const run = await runFor(api, cookie, 'repeat-gaps');
		expect(run.cards.map((card) => card.section.number)).toEqual([1, 1, 1]);
		expect(run.cards[0].milestones.map((milestone) => milestone.name)).toEqual([
			'Early Pier',
			'Planned Pier Rebuild'
		]);
		expect(run.cards[0].milestones[1].fields).toEqual([{ key: 'what', text: 'A rebuilt pier.' }]);
		api.close();
	});

	it('rejects readers without a session and unknown run kinds', async () => {
		const api = createTestApi();

		const anonymous = await api.app.request('/api/tours/HARTCO-2026/runs/learn-new');
		expect(anonymous.status).toBe(401);

		const cookie = await cookieForLearner(api, 8104);
		const unknown = await api.app.request('/api/tours/HARTCO-2026/runs/single-section', {
			headers: { cookie }
		});
		expect(unknown.status).toBe(404);
		api.close();
	});
});

describe('run construction rules', () => {
	const section = (number: number, name: string): RunSectionInput => ({
		section: { number, name },
		topics: [
			{
				id: number * 10,
				position: 1,
				name: `${name} topic`,
				milestones: [
					{
						id: number * 100,
						position: 1,
						name: 'Overview',
						fields: [{ key: 'what', text: 'A fact', notApplicable: false }]
					}
				]
			}
		]
	});

	it('orders selected sections by number and flattens their cards', () => {
		const run = buildRun('learn-new', [section(9, 'Nine'), section(6, 'Six')]);

		expect(run.cards.map((card) => card.section.number)).toEqual([6, 9]);
		expect(run.cards[0].section.name).toBe('Six');
		expect(run.cards[0].topicCount).toBe(1);
	});

	it('selects all sections for Learn new and only gap sections for Repeat', () => {
		const sections = [
			{ number: 9, unlearned: 0 },
			{ number: 6, unlearned: 2 },
			{ number: 7, unlearned: 0 },
			{ number: 8, unlearned: 1 }
		];

		expect(selectedSectionNumbers('learn-new', sections)).toEqual([6, 7, 8, 9]);
		expect(selectedSectionNumbers('repeat-gaps', sections)).toEqual([6, 8]);
	});

	it('steps across section boundaries and reports exhaustion', () => {
		expect(stepRun(3, 0, 'next')).toBe(1);
		expect(stepRun(3, 1, 'back')).toBe(0);
		expect(stepRun(3, 0, 'back')).toBe(0);
		expect(stepRun(3, 2, 'next')).toBeNull();
	});
});
