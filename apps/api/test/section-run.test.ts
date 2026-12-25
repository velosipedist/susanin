import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	FIELD_KEYS,
	type FieldKey,
	type FieldStateValue,
	type SectionRun,
	type Verdicts
} from '@susanin/shared';
import { accounts, fieldStates, milestoneFields, milestones, topics } from '../src/db/schema';
import { firstTourId } from './cli-helpers';
import { cookieForLearner, createTestApi, getHome, type TestApi } from './helpers';

async function cardsFor(api: TestApi, cookie: string, section = 2) {
	const response = await api.app.request(
		`/api/tours/HARTCO-2026/sections/${section}/cards`,
		{
			headers: { cookie }
		}
	);
	expect(response.status).toBe(200);
	return (await response.json()) as SectionRun;
}

async function grade(
	api: TestApi,
	cookie: string,
	milestoneId: number,
	verdicts: Verdicts
): Promise<Response> {
	return api.app.request(`/api/tours/HARTCO-2026/milestones/${milestoneId}/progress`, {
		method: 'POST',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify({ verdicts })
	});
}

function allVerdicts(keys: readonly FieldKey[], value: FieldStateValue = 'learned'): Verdicts {
	const verdicts: Verdicts = {};
	for (const key of keys) verdicts[key] = value;
	return verdicts;
}

describe('section cards over HTTP', () => {
	it('returns ordered Topics carrying ordered visible Milestones and canonical Fields', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8001);

		const run = await cardsFor(api, cookie);

		expect(run.section).toEqual({ number: 2, name: 'Sample Old Town' });
		expect(run.topicCount).toBe(2);
		expect(run.cards.map((card) => card.position)).toEqual([1, 2]);
		expect(run.cards[0].milestones.map((milestone) => milestone.name)).toEqual([
			'Temple Founding'
		]);
		expect(run.cards[0].milestones[0].fields.map((field) => field.key)).toEqual([
			'what',
			'when',
			'where',
			'why'
		]);
		// Example Market has all six fields authored and applicable.
		expect(run.cards[1].milestones[0].fields.map((field) => field.key)).toEqual([...FIELD_KEYS]);
		expect(run.cards.every((card) => !('side' in card))).toBe(true);
		expect(run.cards[0].progress).toEqual({ learned: 0, unlearned: 0, untouched: 4 });
		expect(run.cards[1].progress).toEqual({ learned: 0, unlearned: 0, untouched: 6 });
		api.close();
	});

	it('omits empty Milestones and Topics and hides not-applicable and empty Fields', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8002);

		const first = api.db
			.select()
			.from(topics)
			.where(eq(topics.sectionNumber, 2))
			.orderBy(topics.position)
			.get();
		const milestone = api.db
			.select()
			.from(milestones)
			.where(eq(milestones.topicId, first!.id))
			.get();

		api.db
			.update(milestoneFields)
			.set({ notApplicable: true })
			.where(
				and(eq(milestoneFields.milestoneId, milestone!.id), eq(milestoneFields.key, 'what'))
			)
			.run();
		api.db
			.update(milestoneFields)
			.set({ text: '' })
			.where(
				and(eq(milestoneFields.milestoneId, milestone!.id), eq(milestoneFields.key, 'when'))
			)
			.run();
		api.db
			.insert(milestones)
			.values({ topicId: first!.id, position: 2, name: 'Unwritten Milestone' })
			.run();

		const empty = api.db
			.insert(topics)
			.values({
				tourId: firstTourId(api.db),
				sectionNumber: 2,
				position: 3,
				name: 'No facts yet',
				side: null
			})
			.returning({ id: topics.id })
			.get();
		expect(empty).toBeDefined();
		api.db
			.insert(milestones)
			.values({ topicId: empty!.id, position: 1, name: 'Overview' })
			.run();

		const run = await cardsFor(api, cookie);

		expect(run.topicCount).toBe(3);
		expect(run.cards).toHaveLength(2);
		expect(run.cards[0].milestones).toHaveLength(1);
		expect(run.cards[0].milestones[0].fields.map((field) => field.key)).toEqual([
			'where',
			'why'
		]);
		expect(run.cards[0].progress).toEqual({ learned: 0, unlearned: 0, untouched: 2 });
		expect(run.cards.some((card) => card.id === empty!.id)).toBe(false);
		api.close();
	});

	it('counts per-Topic progress across visible Milestones in order', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8007);
		const topic = api.db
			.select()
			.from(topics)
			.where(eq(topics.sectionNumber, 1))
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

		const before = await cardsFor(api, cookie, 1);
		const beforeTopic = before.cards.find((card) => card.id === topic!.id);
		expect(beforeTopic?.milestones.map((milestone) => milestone.name)).toEqual([
			'Early Pier',
			'Planned Pier Rebuild'
		]);
		expect(beforeTopic?.progress).toEqual({ learned: 0, unlearned: 0, untouched: 5 });

		const saved = await grade(api, cookie, sibling!.id, { what: 'learned' });
		expect(saved.status).toBe(200);

		const after = await cardsFor(api, cookie, 1);
		const afterTopic = after.cards.find((card) => card.id === topic!.id);
		expect(afterTopic?.progress).toEqual({ learned: 1, unlearned: 0, untouched: 4 });
		api.close();
	});

	it('rejects readers without a session', async () => {
		const api = createTestApi();

		const read = await api.app.request('/api/tours/HARTCO-2026/sections/2/cards');
		const write = await api.app.request('/api/tours/HARTCO-2026/milestones/1/progress', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ verdicts: {} })
		});

		expect(read.status).toBe(401);
		expect(write.status).toBe(401);
		api.close();
	});
});

describe('writing a whole Milestone over HTTP', () => {
	it('writes every verdict in one transaction and moves the home counts', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8003);

		const run = await cardsFor(api, cookie);
		const milestone = run.cards[1].milestones[0];
		const verdicts: Verdicts = { ...allVerdicts(FIELD_KEYS), why: 'unlearned' };

		const response = await grade(api, cookie, milestone.id, verdicts);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });

		const account = api.db.select({ id: accounts.id }).from(accounts).get();
		const states = api.db
			.select()
			.from(fieldStates)
			.where(eq(fieldStates.accountId, account!.id))
			.all();

		expect(states).toHaveLength(6);
		expect(states.every((state) => state.milestoneId === milestone.id)).toBe(true);
		expect(states.every((state) => state.gradedAt === api.config.now())).toBe(true);
		expect(states.map((state) => [state.fieldKey, state.value]).sort()).toEqual([
			['how', 'learned'],
			['what', 'learned'],
			['when', 'learned'],
			['where', 'learned'],
			['who', 'learned'],
			['why', 'unlearned']
		]);

		const home = (await (await getHome(api, cookie)).json()) as {
			sections: { number: number; learned: number; unlearned: number; untouched: number }[];
		};
		expect(home.sections.find((section) => section.number === 2)).toMatchObject({
			learned: 5,
			unlearned: 1,
			untouched: 4
		});
		api.close();
	});

	it('keeps per-Account verdicts isolated on the same Milestone', async () => {
		const api = createTestApi();
		const firstCookie = await cookieForLearner(api, 8008);
		const secondCookie = await cookieForLearner(api, 8009);
		const run = await cardsFor(api, firstCookie);
		const milestone = run.cards[1].milestones[0];

		const firstWrite = await grade(
			api,
			firstCookie,
			milestone.id,
			allVerdicts(FIELD_KEYS)
		);
		const secondWrite = await grade(
			api,
			secondCookie,
			milestone.id,
			allVerdicts(FIELD_KEYS, 'unlearned')
		);
		expect(firstWrite.status).toBe(200);
		expect(secondWrite.status).toBe(200);

		const firstHome = (await (await getHome(api, firstCookie)).json()) as {
			sections: { number: number; learned: number; unlearned: number }[];
		};
		const secondHome = (await (await getHome(api, secondCookie)).json()) as {
			sections: { number: number; learned: number; unlearned: number }[];
		};

		expect(firstHome.sections.find((section) => section.number === 2)).toMatchObject({
			learned: 6,
			unlearned: 0
		});
		expect(secondHome.sections.find((section) => section.number === 2)).toMatchObject({
			learned: 0,
			unlearned: 6
		});
		api.close();
	});

	it('refuses a partial Milestone and writes nothing', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8004);

		const run = await cardsFor(api, cookie);
		const milestone = run.cards[0].milestones[0];

		const response = await grade(api, cookie, milestone.id, {
			what: 'learned',
			when: 'learned'
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'incomplete-card' });
		expect(api.db.select().from(fieldStates).all()).toEqual([]);
		api.close();
	});

	it('refuses a verdict for a not-applicable field and keeps the old states', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8005);

		const run = await cardsFor(api, cookie);
		const milestone = run.cards[1].milestones[0];

		const saved = await grade(api, cookie, milestone.id, allVerdicts(FIELD_KEYS));
		expect(saved.status).toBe(200);

		api.db
			.update(milestoneFields)
			.set({ notApplicable: true })
			.where(
				and(eq(milestoneFields.milestoneId, milestone.id), eq(milestoneFields.key, 'what'))
			)
			.run();

		const refused = await grade(api, cookie, milestone.id, allVerdicts(FIELD_KEYS));
		expect(refused.status).toBe(400);

		const account = api.db.select({ id: accounts.id }).from(accounts).get();
		const states = api.db
			.select()
			.from(fieldStates)
			.where(eq(fieldStates.accountId, account!.id))
			.all();

		expect(states).toHaveLength(6);
		api.close();
	});

	it('returns 404 for an unknown Milestone and 400 when it has no gradeable field', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8006);

		const unknown = await grade(api, cookie, 99_999, { what: 'learned' });
		expect(unknown.status).toBe(404);
		expect(await unknown.json()).toEqual({ error: 'milestone-not-found' });

		const emptyTopic = api.db
			.insert(topics)
			.values({
				tourId: firstTourId(api.db),
				sectionNumber: 2,
				position: 3,
				name: 'No facts yet',
				side: null
			})
			.returning({ id: topics.id })
			.get();
		const emptyMilestone = api.db
			.insert(milestones)
			.values({ topicId: emptyTopic!.id, position: 1, name: 'Overview' })
			.returning({ id: milestones.id })
			.get();

		const response = await grade(api, cookie, emptyMilestone!.id, {});
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'no-gradeable-fields' });
		expect(api.db.select().from(fieldStates).all()).toEqual([]);
		api.close();
	});

	it('retires the old Topic progress endpoint without writing', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8010);

		const run = await cardsFor(api, cookie);
		const card = run.cards[1];
		const response = await api.app.request(
			`/api/tours/HARTCO-2026/topics/${card.id}/progress`,
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: allVerdicts(FIELD_KEYS) })
			}
		);

		expect(response.status).toBe(404);
		expect(api.db.select().from(fieldStates).all()).toEqual([]);
		api.close();
	});
});
