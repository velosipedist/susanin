import { eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { SectionListResponse } from '@susanin/shared';
import { accounts, milestoneFields, milestones, topics } from '../src/db/schema';
import { writeMilestoneFieldStates } from '../src/store/field-states';
import {
	clearAllFields,
	clearSectionFields,
	cookieForLearner,
	createTestApi,
	milestoneIn,
	type TestApi
} from './helpers';

async function listFor(api: TestApi, cookie: string): Promise<SectionListResponse> {
	const response = await api.app.request('/api/tours/HARTCO-2026/sections', {
		headers: { cookie }
	});
	expect(response.status).toBe(200);
	return (await response.json()) as SectionListResponse;
}

describe('all sections list over HTTP', () => {
	it('lists every filled section in number order without in-scope labels', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8201);

		const list = await listFor(api, cookie);

		expect(list.account).toEqual({ firstName: 'Mei' });
		expect(list.tour).toEqual({ alias: 'HARTCO-2026', name: 'HARTCO-2026' });
		expect('group' in list.account).toBe(false);
		expect(list.totalSections).toBe(5);
		expect(list.sections).toHaveLength(5);
		expect(list.sections.map((section) => section.number)).toEqual([1, 2, 3, 4, 5]);
		expect(list.sections.every((section) => !('inScope' in section))).toBe(true);
		expect(list.sections.every((section) => section.name.length > 0)).toBe(true);
		api.close();
	});

	it('counts progress in every section', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8202);
		const accountId = api.db.select({ id: accounts.id }).from(accounts).get()!.id;

		writeMilestoneFieldStates(api.db, {
			accountId,
			milestoneId: milestoneIn(api, 1, 1).id,
			gradedAt: api.config.now(),
			states: { what: 'learned', when: 'unlearned' }
		});

		const list = await listFor(api, cookie);
		const first = list.sections.find((section) => section.number === 1);

		expect(first).toEqual({
			number: 1,
			name: 'Example Waterfront',
			learned: 1,
			unlearned: 1,
			untouched: 7
		});
		api.close();
	});

	it('omits a section with no authored content from the filled list', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8203);
		clearSectionFields(api, 5);

		const list = await listFor(api, cookie);

		expect(list.sections.map((section) => section.number)).toEqual([1, 2, 3, 4]);
		expect(list.totalSections).toBe(4);

		const cards = await api.app.request('/api/tours/HARTCO-2026/sections/5/cards', {
			headers: { cookie }
		});
		expect(cards.status).toBe(200);
		expect(((await cards.json()) as { cards: unknown[] }).cards).toEqual([]);
		api.close();
	});

	it('omits a section whose fields are all marked not applicable', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8206);

		const milestoneIds = api.db
			.select({ id: milestones.id })
			.from(milestones)
			.innerJoin(topics, eq(topics.id, milestones.topicId))
			.where(eq(topics.sectionNumber, 4))
			.all()
			.map((milestone) => milestone.id);

		api.db
			.update(milestoneFields)
			.set({ notApplicable: true })
			.where(inArray(milestoneFields.milestoneId, milestoneIds))
			.run();

		const list = await listFor(api, cookie);

		expect(list.sections.map((section) => section.number)).toEqual([1, 2, 3, 5]);
		expect(list.totalSections).toBe(4);
		api.close();
	});

	it('returns 404 when every section is empty and the Tour is hidden', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8205);
		clearAllFields(api);

		const response = await api.app.request('/api/tours/HARTCO-2026/sections', {
			headers: { cookie }
		});

		expect(response.status).toBe(404);
		api.close();
	});

	it('serves a section on its own', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8204);

		const response = await api.app.request('/api/tours/HARTCO-2026/sections/1/cards', {
			headers: { cookie }
		});

		expect(response.status).toBe(200);
		const run = (await response.json()) as { section: { number: number }; cards: unknown[] };
		expect(run.section.number).toBe(1);
		expect(run.cards.length).toBeGreaterThan(0);
		api.close();
	});

	it('rejects readers without a session', async () => {
		const api = createTestApi();

		const response = await api.app.request('/api/tours/HARTCO-2026/sections');
		expect(response.status).toBe(401);
		api.close();
	});
});
