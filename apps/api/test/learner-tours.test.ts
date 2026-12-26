import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
	HomeResponse,
	Run,
	SectionListResponse,
	SectionRun,
	TourListResponse
} from '@susanin/shared';
import { parseContent } from '../src/content';
import { fieldStates, milestoneFields, sections, topics, tours } from '../src/db/schema';
import { persistContent } from '../src/persist/persist';
import { fixtureText } from './cli-helpers';
import {
	callRoute,
	cookieForLearner,
	createTestApi,
	milestoneForTopic,
	tourIdFor,
	type ApiRoute,
	type TestApi
} from './helpers';

function persistTourYaml(api: TestApi, yaml: string): void {
	persistContent({ db: api.db, content: parseContent(yaml) });
}

/** Persists a clone of the fixture under another Tour alias and name. */
function persistFixtureTour(api: TestApi, alias: string, name: string): void {
	persistTourYaml(
		api,
		fixtureText
			.replace('tour_alias: HARTCO-2026', `tour_alias: ${alias}`)
			.replace('name: HARTCO-2026', `name: ${name}`)
	);
}

/** Persists a Tour whose Section holds no authored, applicable field. */
function persistHiddenTour(api: TestApi, alias: string, name: string): void {
	persistTourYaml(
		api,
		`tour_alias: ${alias}
name: ${name}
sections:
  - number: 1
    name: Hidden Section
    topics:
      - name: Hidden Topic
        milestones:
          - name: Overview
            fields:
              what: {}
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`
	);
}

/** Persists a two-Topic Tour where each Topic has one authored what field. */
function persistSmallTour(api: TestApi, alias: string, name: string): void {
	persistTourYaml(
		api,
		`tour_alias: ${alias}
name: ${name}
sections:
  - number: 1
    name: Other Section
    topics:
      - name: Other First Topic
        milestones:
          - name: Overview
            fields:
              what:
                text: Other first fact.
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
      - name: Other Second Topic
        milestones:
          - name: Overview
            fields:
              what:
                text: Other second fact.
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`
	);
}

/** Persists a one-Topic Tour with one authored what field. */
function persistSingleFieldTour(api: TestApi, alias: string, name: string): void {
	persistTourYaml(
		api,
		`tour_alias: ${alias}
name: ${name}
sections:
  - number: 1
    name: Single Section
    topics:
      - name: Single Topic
        milestones:
          - name: Overview
            fields:
              what:
                text: Single fact.
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`
	);
}

function topicsFor(api: TestApi, alias: string) {
	const tourId = tourIdFor(api, alias);
	return api.db
		.select()
		.from(topics)
		.where(eq(topics.tourId, tourId))
		.orderBy(topics.sectionNumber, topics.position)
		.all();
}

describe('learner Tours directory over HTTP', () => {
	it('lists only Showable Tours ordered by display name with alias tiebreak', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 9001);
		persistFixtureTour(api, 'ZEBRA-1', 'zebra tour');
		persistFixtureTour(api, 'ALPHA-B', 'Alpha Tour');
		persistFixtureTour(api, 'ALPHA-A', 'alpha tour');
		persistHiddenTour(api, 'HIDDEN-1', 'Hidden Tour');
		persistTourYaml(
			api,
			`tour_alias: NA-1
name: All Not Applicable
sections:
  - number: 1
    name: Empty Section
    topics:
      - name: Not Applicable Topic
        milestones:
          - name: Overview
            fields:
              what:
                notApplicable: true
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`
		);

		const response = await api.app.request('/api/tours', { headers: { cookie } });
		expect(response.status).toBe(200);
		const body = (await response.json()) as TourListResponse;

		expect(body).toEqual({
			tours: [
				{ alias: 'ALPHA-A', name: 'alpha tour' },
				{ alias: 'ALPHA-B', name: 'Alpha Tour' },
				{ alias: 'HARTCO-2026', name: 'HARTCO-2026' },
				{ alias: 'ZEBRA-1', name: 'zebra tour' }
			]
		});
		api.close();
	});

	it('requires a signed-in Account on the directory and every Tour-scoped route', async () => {
		const api = createTestApi();

		const routes: ApiRoute[] = [
			{ method: 'GET', path: '/api/tours' },
			{ method: 'GET', path: '/api/tours/HARTCO-2026' },
			{ method: 'GET', path: '/api/tours/HARTCO-2026/sections' },
			{ method: 'GET', path: '/api/tours/HARTCO-2026/runs/learn-new' },
			{ method: 'GET', path: '/api/tours/HARTCO-2026/sections/1/cards' },
			{
				method: 'POST',
				path: '/api/tours/HARTCO-2026/milestones/1/progress',
				body: { verdicts: {} }
			}
		];

		for (const route of routes) {
			const response = await callRoute(api, route);
			expect(response.status, `${route.method} ${route.path}`).toBe(401);
		}
		api.close();
	});

	it('hides Tours with no Topics or any milestone-less Topic while allowing empty Sections', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 9010);

		persistTourYaml(
			api,
			`tour_alias: EMPTY-1
name: Empty Tour
sections:
  - number: 1
    name: Empty Section
    topics: []
`
		);
		persistTourYaml(
			api,
			`tour_alias: MIXED-1
name: Mixed Tour
sections:
  - number: 1
    name: Empty Section
    topics: []
  - number: 2
    name: Filled Section
    topics:
      - name: Filled Topic
        milestones:
          - name: Overview
            fields:
              what:
                text: A fact.
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`
		);
		persistSingleFieldTour(api, 'LOOSE-1', 'Loose Tour');
		const looseTourId = tourIdFor(api, 'LOOSE-1');
		const looseTopic = api.db
			.insert(topics)
			.values({
				tourId: looseTourId,
				sectionNumber: 1,
				position: 2,
				name: 'Milestone-less Topic',
				side: null
			})
			.returning({ id: topics.id })
			.get();

		const list = (await (
			await api.app.request('/api/tours', { headers: { cookie } })
		).json()) as TourListResponse;
		const aliases = list.tours.map((tour) => tour.alias);
		expect(aliases).toContain('MIXED-1');
		expect(aliases).not.toContain('EMPTY-1');
		expect(aliases).not.toContain('LOOSE-1');

		for (const path of [
			'/api/tours/EMPTY-1',
			'/api/tours/LOOSE-1',
			'/api/tours/LOOSE-1/sections/1/cards'
		]) {
			const response = await api.app.request(path, { headers: { cookie } });
			expect(response.status, path).toBe(404);
		}
		const mixedHome = await api.app.request('/api/tours/MIXED-1', { headers: { cookie } });
		expect(mixedHome.status).toBe(200);

		api.db.delete(topics).where(eq(topics.id, looseTopic!.id)).run();
		const restored = (await (
			await api.app.request('/api/tours', { headers: { cookie } })
		).json()) as TourListResponse;
		expect(restored.tours.map((tour) => tour.alias)).toContain('LOOSE-1');
		api.close();
	});

	it('treats whitespace-only Milestone Fields as unwritten for Showable filtering and progress', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 9011);

		persistTourYaml(
			api,
			`tour_alias: BLANK-1
name: Blank Tour
sections:
  - number: 1
    name: Blank Section
    topics:
      - name: Blank Topic
        milestones:
          - name: Overview
            fields:
              what:
                text: "\\t \\n"
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`
		);
		persistTourYaml(
			api,
			`tour_alias: PADDED-1
name: Padded Tour
sections:
  - number: 1
    name: Padded Section
    topics:
      - name: Padded Topic
        milestones:
          - name: Overview
            fields:
              what:
                text: '   '
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
      - name: Authored Topic
        milestones:
          - name: Overview
            fields:
              what:
                text: Real fact.
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
`
		);

		const list = (await (
			await api.app.request('/api/tours', { headers: { cookie } })
		).json()) as TourListResponse;
		const aliases = list.tours.map((tour) => tour.alias);
		expect(aliases).not.toContain('BLANK-1');
		expect(aliases).toContain('PADDED-1');

		const homeResponse = await api.app.request('/api/tours/PADDED-1', {
			headers: { cookie }
		});
		expect(homeResponse.status).toBe(200);
		const home = (await homeResponse.json()) as HomeResponse;
		expect(home.sections).toEqual([
			{ number: 1, name: 'Padded Section', learned: 0, unlearned: 0, untouched: 1 }
		]);
		api.close();
	});
});

describe('Tour-scoped learner routes over HTTP', () => {
	it('returns 404 for unknown, wrong-case and hidden aliases on every Tour-scoped route', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 9002);
		persistHiddenTour(api, 'HIDDEN-1', 'Hidden Tour');
		const milestoneId = milestoneForTopic(api, topicsFor(api, 'HARTCO-2026')[0].id).id;

		for (const alias of ['UNKNOWN-1', 'HIDDEN-1', 'hartco-2026']) {
			const routes: ApiRoute[] = [
				{ method: 'GET', path: `/api/tours/${alias}` },
				{ method: 'GET', path: `/api/tours/${alias}/sections` },
				{ method: 'GET', path: `/api/tours/${alias}/runs/learn-new` },
				{ method: 'GET', path: `/api/tours/${alias}/runs/repeat-gaps` },
				{ method: 'GET', path: `/api/tours/${alias}/sections/1/cards` },
				{
					method: 'POST',
					path: `/api/tours/${alias}/milestones/${milestoneId}/progress`,
					body: { verdicts: { what: 'learned' } }
				}
			];

			for (const route of routes) {
				const response = await callRoute(api, route, cookie);
				expect(response.status, `${route.method} ${route.path}`).toBe(404);
				expect(await response.json()).toEqual({ error: 'tour-not-found' });
			}
		}
		api.close();
	});

	it('retires the old unkeyed learner content routes', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 9003);
		const routes: ApiRoute[] = [
			{ method: 'GET', path: '/api/home' },
			{ method: 'GET', path: '/api/sections' },
			{ method: 'GET', path: '/api/runs/learn-new' },
			{ method: 'GET', path: '/api/sections/1/cards' },
			{
				method: 'POST',
				path: '/api/topics/1/progress',
				body: { verdicts: { what: 'learned' } }
			}
		];

		for (const route of routes) {
			const response = await callRoute(api, route, cookie);
			expect(response.status, `${route.method} ${route.path}`).toBe(404);
		}
		api.close();
	});

	it('scopes home, sections, runs, cards and progress to the named Tour', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 9004);
		persistSmallTour(api, 'OTHER-2026', 'Other Tour');
		const hartcoTopics = topicsFor(api, 'HARTCO-2026');
		const otherTopics = topicsFor(api, 'OTHER-2026');
		const hartcoMilestoneId = milestoneForTopic(api, hartcoTopics[0].id).id;
		const otherMilestoneIds = otherTopics.map(
			(topic) => milestoneForTopic(api, topic.id).id
		);

		const homeResponse = await api.app.request('/api/tours/OTHER-2026', {
			headers: { cookie }
		});
		expect(homeResponse.status).toBe(200);
		const home = (await homeResponse.json()) as HomeResponse;
		expect(home).toEqual({
			account: { firstName: 'Mei' },
			tour: { alias: 'OTHER-2026', name: 'Other Tour' },
			sections: [
				{ number: 1, name: 'Other Section', learned: 0, unlearned: 0, untouched: 2 }
			],
			totalSections: 1
		});

		const sectionsResponse = await api.app.request('/api/tours/OTHER-2026/sections', {
			headers: { cookie }
		});
		expect(sectionsResponse.status).toBe(200);
		const list = (await sectionsResponse.json()) as SectionListResponse;
		expect(list.tour).toEqual({ alias: 'OTHER-2026', name: 'Other Tour' });
		expect(list.sections).toEqual(home.sections);
		expect(list.totalSections).toBe(1);

		const cardsResponse = await api.app.request('/api/tours/OTHER-2026/sections/1/cards', {
			headers: { cookie }
		});
		expect(cardsResponse.status).toBe(200);
		const sectionRun = (await cardsResponse.json()) as SectionRun;
		expect(sectionRun.section).toEqual({ number: 1, name: 'Other Section' });
		expect(sectionRun.cards.map((card) => card.id)).toEqual(otherTopics.map((topic) => topic.id));

		const missingSection = await api.app.request('/api/tours/OTHER-2026/sections/2/cards', {
			headers: { cookie }
		});
		expect(missingSection.status).toBe(404);

		const runResponse = await api.app.request('/api/tours/OTHER-2026/runs/learn-new', {
			headers: { cookie }
		});
		expect(runResponse.status).toBe(200);
		const otherRun = (await runResponse.json()) as Run;
		expect(otherRun.kind).toBe('learn-new');
		expect(otherRun.cards.map((card) => card.id)).toEqual(
			otherTopics.map((topic) => topic.id)
		);
		expect(otherRun.cards.every((card) => card.section.name === 'Other Section')).toBe(true);

		const hartcoRunResponse = await api.app.request('/api/tours/HARTCO-2026/runs/learn-new', {
			headers: { cookie }
		});
		const hartcoRun = (await hartcoRunResponse.json()) as Run;
		expect(hartcoRun.cards.some((card) => card.id === otherTopics[0].id)).toBe(false);

		const foreignGrade = await api.app.request(
			`/api/tours/OTHER-2026/milestones/${hartcoMilestoneId}/progress`,
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: { what: 'learned', when: 'learned' } })
			}
		);
		expect(foreignGrade.status).toBe(404);
		expect(await foreignGrade.json()).toEqual({ error: 'milestone-not-found' });

		const otherGradeInHartco = await api.app.request(
			`/api/tours/HARTCO-2026/milestones/${otherMilestoneIds[0]}/progress`,
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: { what: 'learned' } })
			}
		);
		expect(otherGradeInHartco.status).toBe(404);
		expect(await otherGradeInHartco.json()).toEqual({ error: 'milestone-not-found' });
		expect(api.db.select().from(fieldStates).all()).toEqual([]);

		const saved = await api.app.request(
			`/api/tours/OTHER-2026/milestones/${otherMilestoneIds[0]}/progress`,
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: { what: 'learned' } })
			}
		);
		expect(saved.status).toBe(200);
		expect(await saved.json()).toEqual({ ok: true });

		const savedGap = await api.app.request(
			`/api/tours/OTHER-2026/milestones/${otherMilestoneIds[1]}/progress`,
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: { what: 'unlearned' } })
			}
		);
		expect(savedGap.status).toBe(200);

		const otherHome = (await (
			await api.app.request('/api/tours/OTHER-2026', { headers: { cookie } })
		).json()) as HomeResponse;
		expect(otherHome.sections).toEqual([
			{ number: 1, name: 'Other Section', learned: 1, unlearned: 1, untouched: 0 }
		]);

		const hartcoHome = (await (
			await api.app.request('/api/tours/HARTCO-2026', { headers: { cookie } })
		).json()) as HomeResponse;
		expect(hartcoHome.sections.every((section) => section.learned === 0)).toBe(true);
		expect(hartcoHome.sections.every((section) => section.unlearned === 0)).toBe(true);

		const otherGaps = (await (
			await api.app.request('/api/tours/OTHER-2026/runs/repeat-gaps', {
				headers: { cookie }
			})
		).json()) as Run;
		expect(otherGaps.cards.map((card) => card.id)).toEqual(
			otherTopics.map((topic) => topic.id)
		);

		const hartcoGaps = (await (
			await api.app.request('/api/tours/HARTCO-2026/runs/repeat-gaps', {
				headers: { cookie }
			})
		).json()) as Run;
		expect(hartcoGaps.cards).toEqual([]);
		api.close();
	});

	it('keeps a hidden Tour stored with its content and progress and restores it when learnable', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 9005);
		persistSingleFieldTour(api, 'HIDE-2026', 'Hideable Tour');
		const topic = topicsFor(api, 'HIDE-2026')[0];
		const milestoneId = milestoneForTopic(api, topic.id).id;
		const whatField = api.db
			.select()
			.from(milestoneFields)
			.where(
				and(eq(milestoneFields.milestoneId, milestoneId), eq(milestoneFields.key, 'what'))
			)
			.get();
		expect(whatField?.text).toBe('Single fact.');

		const graded = await api.app.request(
			`/api/tours/HIDE-2026/milestones/${milestoneId}/progress`,
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: { what: 'learned' } })
			}
		);
		expect(graded.status).toBe(200);

		api.db
			.update(milestoneFields)
			.set({ text: '' })
			.where(
				and(eq(milestoneFields.milestoneId, milestoneId), eq(milestoneFields.key, 'what'))
			)
			.run();

		const hiddenList = (await (
			await api.app.request('/api/tours', { headers: { cookie } })
		).json()) as TourListResponse;
		expect(hiddenList.tours.some((tour) => tour.alias === 'HIDE-2026')).toBe(false);

		for (const path of [
			'/api/tours/HIDE-2026',
			'/api/tours/HIDE-2026/sections',
			'/api/tours/HIDE-2026/runs/learn-new',
			'/api/tours/HIDE-2026/sections/1/cards'
		]) {
			const response = await api.app.request(path, { headers: { cookie } });
			expect(response.status, path).toBe(404);
		}
		const refusedProgress = await api.app.request(
			`/api/tours/HIDE-2026/milestones/${milestoneId}/progress`,
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: { what: 'unlearned' } })
			}
		);
		expect(refusedProgress.status).toBe(404);

		expect(
			api.db.select().from(tours).where(eq(tours.alias, 'HIDE-2026')).get()
		).toBeDefined();
		expect(
			api.db
				.select()
				.from(sections)
				.where(eq(sections.tourId, tourIdFor(api, 'HIDE-2026')))
				.get()
		).toMatchObject({ number: 1, name: 'Single Section' });
		expect(
			api.db.select().from(topics).where(eq(topics.id, topic.id)).get()
		).toMatchObject({ name: 'Single Topic' });
		expect(api.db.select().from(fieldStates).all()).toEqual([
			expect.objectContaining({
				accountId: expect.any(Number),
				milestoneId,
				fieldKey: 'what',
				value: 'learned'
			})
		]);

		api.db
			.update(milestoneFields)
			.set({ text: 'Single fact.' })
			.where(
				and(eq(milestoneFields.milestoneId, milestoneId), eq(milestoneFields.key, 'what'))
			)
			.run();

		const visibleList = (await (
			await api.app.request('/api/tours', { headers: { cookie } })
		).json()) as TourListResponse;
		expect(visibleList.tours).toContainEqual({
			alias: 'HIDE-2026',
			name: 'Hideable Tour'
		});

		const restoredResponse = await api.app.request('/api/tours/HIDE-2026', {
			headers: { cookie }
		});
		expect(restoredResponse.status).toBe(200);
		const restored = (await restoredResponse.json()) as HomeResponse;
		expect(restored).toEqual({
			account: { firstName: 'Mei' },
			tour: { alias: 'HIDE-2026', name: 'Hideable Tour' },
			sections: [
				{ number: 1, name: 'Single Section', learned: 1, unlearned: 0, untouched: 0 }
			],
			totalSections: 1
		});
		api.close();
	});
});
