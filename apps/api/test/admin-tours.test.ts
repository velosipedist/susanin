import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
	AdminSectionDraft,
	AdminSectionOrderResponse,
	AdminSectionReview,
	AdminSectionSaveResponse,
	AdminTourDetailResponse,
	AdminTourListResponse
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
	onboardLearner,
	signIn,
	type ApiRoute,
	type TestApi
} from './helpers';

const ADMIN_TELEGRAM_ID = 8501;
const LEARNER_TELEGRAM_ID = 8502;

function createAdminApi(): TestApi {
	return createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
}

async function adminCookie(api: TestApi): Promise<string> {
	await onboardLearner(api, {
		telegramId: ADMIN_TELEGRAM_ID,
		firstName: 'Niko'
	});
	const { cookie } = await signIn(api, { telegramId: ADMIN_TELEGRAM_ID, firstName: 'Niko' });
	return cookie;
}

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

/** Persists a Tour whose content has no authored, applicable field. */
function persistHiddenTour(api: TestApi, alias: string, name: string): void {
	persistTourYaml(
		api,
		`tour_alias: ${alias}
name: ${name}
sections:
  - number: 1
    name: Unfinished Section
    topics:
      - name: First Hidden Topic
        milestones:
          - name: Overview
            fields:
              what: {}
              when: {}
              where: {}
              why: {}
              who: {}
              how: {}
      - name: Second Hidden Topic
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

/** Persists a small Tour with one filled Section and two Topics. */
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

describe('admin Tours directory', () => {
	it('lists every Tour including hidden Tours ordered by name with alias tiebreak', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		persistFixtureTour(api, 'ZEBRA-1', 'zebra tour');
		persistFixtureTour(api, 'ALPHA-B', 'Alpha Tour');
		persistFixtureTour(api, 'ALPHA-A', 'alpha tour');
		persistHiddenTour(api, 'HIDDEN-1', 'Hidden Tour');

		const response = await api.app.request('/api/admin/tours', { headers: { cookie } });
		expect(response.status).toBe(200);
		const body = (await response.json()) as AdminTourListResponse;

		expect(body).toEqual({
			tours: [
				{ alias: 'ALPHA-A', name: 'alpha tour', adminTouched: false },
				{ alias: 'ALPHA-B', name: 'Alpha Tour', adminTouched: false },
				{ alias: 'HARTCO-2026', name: 'HARTCO-2026', adminTouched: false },
				{ alias: 'HIDDEN-1', name: 'Hidden Tour', adminTouched: false },
				{ alias: 'ZEBRA-1', name: 'zebra tour', adminTouched: false }
			]
		});
		api.close();
	});

	it('refuses a non-admin and an anonymous caller', async () => {
		const api = createAdminApi();
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID);

		const adminOnly = await api.app.request('/api/admin/tours', { headers: { cookie: learner } });
		const anonymous = await api.app.request('/api/admin/tours');

		expect(adminOnly.status).toBe(403);
		expect(anonymous.status).toBe(401);
		api.close();
	});
});

describe('admin Tour detail and hidden Tours', () => {
	it('returns the selected Tour with its Sections and 404 for unknown aliases', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		persistHiddenTour(api, 'HIDDEN-1', 'Hidden Tour');

		const response = await api.app.request('/api/admin/tours/HARTCO-2026', {
			headers: { cookie }
		});
		expect(response.status).toBe(200);
		const detail = (await response.json()) as AdminTourDetailResponse;
		expect(detail.tour).toEqual({ alias: 'HARTCO-2026', name: 'HARTCO-2026' });
		expect(detail.totalSections).toBe(5);
		expect(detail.sections.map((section) => section.number)).toEqual([1, 2, 3, 4, 5]);
		expect(detail.sections[0]).toEqual({
			number: 1,
			name: 'Example Waterfront',
			topicCount: 3,
			authoredFields: 9,
			notApplicableFields: 3,
			emptyFields: 12,
			status: 'partial'
		});

		const sections = await api.app.request('/api/admin/tours/HARTCO-2026/sections', {
			headers: { cookie }
		});
		expect(sections.status).toBe(200);
		expect(await sections.json()).toEqual({
			sections: detail.sections,
			totalSections: detail.totalSections
		});

		const hidden = await api.app.request('/api/admin/tours/HIDDEN-1', {
			headers: { cookie }
		});
		expect(hidden.status).toBe(200);
		const hiddenBody = (await hidden.json()) as AdminTourDetailResponse;
		expect(hiddenBody.tour).toEqual({ alias: 'HIDDEN-1', name: 'Hidden Tour' });
		expect(hiddenBody.totalSections).toBe(1);
		expect(hiddenBody.sections[0]).toMatchObject({
			number: 1,
			name: 'Unfinished Section',
			topicCount: 2,
			authoredFields: 0,
			status: 'empty'
		});

		const missing = await api.app.request('/api/admin/tours/UNKNOWN-1', {
			headers: { cookie }
		});
		const wrongCase = await api.app.request('/api/admin/tours/hartco-2026', {
			headers: { cookie }
		});
		expect(missing.status).toBe(404);
		expect(wrongCase.status).toBe(404);
		api.close();
	});

	it('lets an admin read and edit a hidden Tour through review, save and reorder', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		persistHiddenTour(api, 'HIDDEN-1', 'Hidden Tour');

		const draftResponse = await api.app.request('/api/admin/tours/HIDDEN-1/sections/1', {
			headers: { cookie }
		});
		expect(draftResponse.status).toBe(200);
		const draft = (await draftResponse.json()) as AdminSectionDraft;
		expect(draft.section).toEqual({ number: 1, name: 'Unfinished Section' });
		expect(draft.topics.map((topic) => topic.name)).toEqual([
			'First Hidden Topic',
			'Second Hidden Topic'
		]);

		const topicResponse = await api.app.request(
			`/api/admin/tours/HIDDEN-1/topics/${draft.topics[0].id}`,
			{ headers: { cookie } }
		);
		expect(topicResponse.status).toBe(200);
		expect(await topicResponse.json()).toEqual(draft);

		const edited: AdminSectionDraft = structuredClone(draft);
		edited.section.name = 'Finished Hidden Section';
		edited.topics[0].milestones[0].fields[0].text = 'Authored hidden fact.';
		const reversed = [...edited.topics].reverse();
		edited.topics = reversed;

		const reviewResponse = await api.app.request(
			'/api/admin/tours/HIDDEN-1/sections/1/review',
			{
				method: 'POST',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ name: edited.section.name, topics: edited.topics })
			}
		);
		expect(reviewResponse.status).toBe(200);
		const review = (await reviewResponse.json()) as AdminSectionReview;
		expect(review.topics).toHaveLength(1);
		expect(review.topics[0]).toMatchObject({
			id: draft.topics[0].id,
			name: 'First Hidden Topic'
		});
		expect(review.topics[0].milestones).toHaveLength(1);
		expect(review.reordered).toBe(true);

		const saveResponse = await api.app.request('/api/admin/tours/HIDDEN-1/sections/1', {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ name: edited.section.name, topics: edited.topics })
		});
		expect(saveResponse.status).toBe(200);
		const saved = (await saveResponse.json()) as AdminSectionSaveResponse;
		expect(saved.draft.section.name).toBe('Finished Hidden Section');
		expect(saved.draft.topics.map((topic) => topic.id)).toEqual(
			reversed.map((topic) => topic.id)
		);
		expect(saved.draft.topics[1].milestones[0].fields[0].text).toBe('Authored hidden fact.');

		const listResponse = await api.app.request('/api/admin/tours', { headers: { cookie } });
		const list = (await listResponse.json()) as AdminTourListResponse;
		expect(list.tours.find((tour) => tour.alias === 'HIDDEN-1')?.adminTouched).toBe(true);

		const orderResponse = await api.app.request(
			'/api/admin/tours/HIDDEN-1/sections/1/order',
			{
				method: 'PUT',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ topicIds: draft.topics.map((topic) => topic.id) })
			}
		);
		expect(orderResponse.status).toBe(200);
		const ordered = (await orderResponse.json()) as AdminSectionOrderResponse;
		expect(ordered.draft.topics.map((topic) => topic.id)).toEqual(
			draft.topics.map((topic) => topic.id)
		);

		const hiddenTour = api.db
			.select({ id: tours.id })
			.from(tours)
			.where(eq(tours.alias, 'HIDDEN-1'))
			.get();
		expect(
			api.db
				.select({ name: sections.name })
				.from(sections)
				.where(eq(sections.tourId, hiddenTour!.id))
				.get()?.name
		).toBe('Finished Hidden Section');
		const firstTopic = api.db
			.select({ id: topics.id })
			.from(topics)
			.where(eq(topics.tourId, hiddenTour!.id))
			.all()
			.find((row) => row.id === draft.topics[0].id);
		expect(firstTopic).toBeDefined();
		const what = api.db
			.select({ text: milestoneFields.text })
			.from(milestoneFields)
			.where(eq(milestoneFields.milestoneId, milestoneForTopic(api, firstTopic!.id).id))
			.all()
			.find((row) => row.text === 'Authored hidden fact.');
		expect(what).toBeDefined();
		api.close();
	});

	it('sets Admin-touched on hidden Tours through save, no-op save and reorder per Tour', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		persistHiddenTour(api, 'HIDDEN-EDIT', 'Hidden Edit');
		persistHiddenTour(api, 'HIDDEN-NOOP', 'Hidden Noop');
		persistHiddenTour(api, 'HIDDEN-ORDER', 'Hidden Order');
		persistHiddenTour(api, 'HIDDEN-UNTOUCHED', 'Hidden Untouched');

		async function flags(): Promise<Map<string, boolean>> {
			const response = await api.app.request('/api/admin/tours', { headers: { cookie } });
			expect(response.status).toBe(200);
			const body = (await response.json()) as AdminTourListResponse;
			return new Map(body.tours.map((tour) => [tour.alias, tour.adminTouched]));
		}

		async function hiddenDraft(alias: string): Promise<AdminSectionDraft> {
			const response = await api.app.request(`/api/admin/tours/${alias}/sections/1`, {
				headers: { cookie }
			});
			expect(response.status).toBe(200);
			return (await response.json()) as AdminSectionDraft;
		}

		async function saveDraft(alias: string, draft: AdminSectionDraft): Promise<Response> {
			return api.app.request(`/api/admin/tours/${alias}/sections/1`, {
				method: 'PUT',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ name: draft.section.name, topics: draft.topics })
			});
		}

		const initial = await flags();
		expect(initial.get('HIDDEN-EDIT')).toBe(false);
		expect(initial.get('HIDDEN-NOOP')).toBe(false);
		expect(initial.get('HIDDEN-ORDER')).toBe(false);
		expect(initial.get('HIDDEN-UNTOUCHED')).toBe(false);

		const edited = await hiddenDraft('HIDDEN-EDIT');
		edited.section.name = 'Edited hidden Section';
		edited.topics[0].milestones[0].fields[0].text = 'Authored hidden fact.';
		expect((await saveDraft('HIDDEN-EDIT', edited)).status).toBe(200);

		const noop = await hiddenDraft('HIDDEN-NOOP');
		const preview = await api.app.request('/api/admin/tours/HIDDEN-NOOP/sections/1/review', {
			method: 'POST',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ name: noop.section.name, topics: noop.topics })
		});
		expect(preview.status).toBe(200);
		expect((await flags()).get('HIDDEN-NOOP')).toBe(false);
		expect((await saveDraft('HIDDEN-NOOP', noop)).status).toBe(200);

		const ordered = await hiddenDraft('HIDDEN-ORDER');
		const orderResponse = await api.app.request(
			'/api/admin/tours/HIDDEN-ORDER/sections/1/order',
			{
				method: 'PUT',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({
					topicIds: ordered.topics.map((topic) => topic.id).reverse()
				})
			}
		);
		expect(orderResponse.status).toBe(200);

		const final = await flags();
		expect(final.get('HIDDEN-EDIT')).toBe(true);
		expect(final.get('HIDDEN-NOOP')).toBe(true);
		expect(final.get('HIDDEN-ORDER')).toBe(true);
		expect(final.get('HIDDEN-UNTOUCHED')).toBe(false);
		expect(final.get('HARTCO-2026')).toBe(false);
		api.close();
	});

	it('keeps section content, topic lookup, save, reorder and progress scoped to one Tour', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		persistSmallTour(api, 'OTHER-2026', 'Other Tour');

		const hartcoDraftResponse = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1', {
			headers: { cookie }
		});
		const otherDraftResponse = await api.app.request('/api/admin/tours/OTHER-2026/sections/1', {
			headers: { cookie }
		});
		expect(hartcoDraftResponse.status).toBe(200);
		expect(otherDraftResponse.status).toBe(200);
		const hartcoDraft = (await hartcoDraftResponse.json()) as AdminSectionDraft;
		const otherDraft = (await otherDraftResponse.json()) as AdminSectionDraft;
		expect(hartcoDraft.section.name).toBe('Example Waterfront');
		expect(otherDraft.section.name).toBe('Other Section');
		expect(otherDraft.topics.map((topic) => topic.name)).toEqual([
			'Other First Topic',
			'Other Second Topic'
		]);

		const foreignTopic = await api.app.request(
			`/api/admin/tours/OTHER-2026/topics/${hartcoDraft.topics[0].id}`,
			{ headers: { cookie } }
		);
		expect(foreignTopic.status).toBe(404);

		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID);
		const otherFirstMilestoneId = otherDraft.topics[0].milestones[0].id;
		const gradeResponse = await api.app.request(
			`/api/tours/OTHER-2026/milestones/${otherFirstMilestoneId}/progress`,
			{
				method: 'POST',
				headers: { cookie: learner, 'content-type': 'application/json' },
				body: JSON.stringify({ verdicts: { what: 'learned' } })
			}
		);
		expect(gradeResponse.status).toBe(200);

		const editedOther: AdminSectionDraft = structuredClone(otherDraft);
		editedOther.section.name = 'Other Section Renamed';
		editedOther.topics[0].milestones[0].fields[0].text = 'Other first fact corrected.';
		const saveResponse = await api.app.request('/api/admin/tours/OTHER-2026/sections/1', {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({
				name: editedOther.section.name,
				topics: editedOther.topics,
				resetProgress: true
			})
		});
		expect(saveResponse.status).toBe(200);
		const saved = (await saveResponse.json()) as AdminSectionSaveResponse;
		expect(saved.draft.section.name).toBe('Other Section Renamed');
		expect(saved.draft.topics[0].milestones[0].fields[0].text).toBe(
			'Other first fact corrected.'
		);

		const reordered: AdminSectionDraft = structuredClone(saved.draft);
		reordered.topics = [...reordered.topics].reverse();
		const orderResponse = await api.app.request('/api/admin/tours/OTHER-2026/sections/1/order', {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ topicIds: reordered.topics.map((topic) => topic.id) })
		});
		expect(orderResponse.status).toBe(200);

		const hartcoAfter = (await (
			await api.app.request('/api/admin/tours/HARTCO-2026/sections/1', {
				headers: { cookie }
			})
		).json()) as AdminSectionDraft;
		expect(hartcoAfter.section.name).toBe('Example Waterfront');
		expect(hartcoAfter.topics.map((topic) => topic.id)).toEqual(
			hartcoDraft.topics.map((topic) => topic.id)
		);
		expect(hartcoAfter.topics[0].milestones[0].fields[0].text).toBe(
			hartcoDraft.topics[0].milestones[0].fields[0].text
		);

		const otherAfter = (await (
			await api.app.request('/api/admin/tours/OTHER-2026/sections/1', {
				headers: { cookie }
			})
		).json()) as AdminSectionDraft;
		expect(otherAfter.section.name).toBe('Other Section Renamed');
		expect(otherAfter.topics.map((topic) => topic.id)).toEqual(
			reordered.topics.map((topic) => topic.id)
		);

		expect(api.db.select().from(fieldStates).all()).toEqual([]);
		api.close();
	});
});

describe('admin Tour routes that do not exist', () => {
	it('returns 404 for unknown aliases on every Tour-scoped route', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const routes: ApiRoute[] = [
			{ method: 'GET', path: '/api/admin/tours/UNKNOWN-1' },
			{ method: 'GET', path: '/api/admin/tours/UNKNOWN-1/sections' },
			{ method: 'GET', path: '/api/admin/tours/UNKNOWN-1/sections/1' },
			{
				method: 'POST',
				path: '/api/admin/tours/UNKNOWN-1/sections/1/review',
				body: { name: 'x', topics: [] }
			},
			{
				method: 'PUT',
				path: '/api/admin/tours/UNKNOWN-1/sections/1',
				body: { name: 'x', topics: [] }
			},
			{
				method: 'PUT',
				path: '/api/admin/tours/UNKNOWN-1/sections/1/order',
				body: { topicIds: [] }
			},
			{ method: 'GET', path: '/api/admin/tours/UNKNOWN-1/topics/1' },
			{ method: 'GET', path: '/api/admin/tours/hartco-2026/sections/1' }
		];

		for (const route of routes) {
			const response = await callRoute(api, route, cookie);
			expect(response.status, `${route.method} ${route.path}`).toBe(404);
		}
		api.close();
	});

	it('offers no Tour create, rename, alias edit or delete route', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const before = api.db.select().from(tours).orderBy(tours.id).all();
		const attempts: ApiRoute[] = [
			{
				method: 'POST',
				path: '/api/admin/tours',
				body: { alias: 'NEW-2026', name: 'New Tour' }
			},
			{
				method: 'PUT',
				path: '/api/admin/tours/HARTCO-2026',
				body: { name: 'Renamed Tour' }
			},
			{
				method: 'PATCH',
				path: '/api/admin/tours/HARTCO-2026',
				body: { alias: 'RENAMED-2026' }
			},
			{ method: 'DELETE', path: '/api/admin/tours/HARTCO-2026' }
		];

		for (const attempt of attempts) {
			const response = await callRoute(api, attempt, cookie);
			expect(response.status, `${attempt.method} ${attempt.path}`).toBe(404);
		}

		expect(api.db.select().from(tours).orderBy(tours.id).all()).toEqual(before);
		api.close();
	});

	it('retires every old unkeyed admin content route', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const routes: ApiRoute[] = [
			{ method: 'GET', path: '/api/admin/dashboard' },
			{ method: 'GET', path: '/api/admin/sections/1' },
			{
				method: 'POST',
				path: '/api/admin/sections/1/review',
				body: { name: 'x', topics: [] }
			},
			{
				method: 'PUT',
				path: '/api/admin/sections/1',
				body: { name: 'x', topics: [] }
			},
			{
				method: 'PUT',
				path: '/api/admin/sections/1/order',
				body: { topicIds: [] }
			},
			{ method: 'GET', path: '/api/admin/topics/1' },
			{ method: 'DELETE', path: '/api/admin/topics/1' },
			{ method: 'POST', path: '/api/admin/sections/1/topics' }
		];

		for (const route of routes) {
			const response = await callRoute(api, route, cookie);
			expect(response.status, `${route.method} ${route.path}`).toBe(404);
		}
		api.close();
	});
});
