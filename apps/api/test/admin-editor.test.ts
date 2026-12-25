import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	FIELD_KEYS,
	type AdminDraftMilestone,
	type AdminDraftTopic,
	type AdminProgressConflict,
	type AdminSectionDraft,
	type AdminSectionReview,
	type AdminSectionSaveResponse,
	type AdminTourListResponse,
	type HomeResponse,
	type SectionRun
} from '@susanin/shared';
import { parseContent } from '../src/content';
import { accounts, fieldStates, milestoneFields, topics, tours } from '../src/db/schema';
import { persistContent } from '../src/persist/persist';
import { fixtureText } from './cli-helpers';
import {
	cookieForLearner,
	createTestApi,
	getHome,
	milestoneForTopic,
	onboardLearner,
	signIn,
	tourIdFor,
	type TestApi
} from './helpers';

const ADMIN_TELEGRAM_ID = 8301;
const LEARNER_ONE = 8302;
const LEARNER_TWO = 8303;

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

async function draftFor(api: TestApi, cookie: string, section = 1): Promise<AdminSectionDraft> {
	const response = await api.app.request(`/api/admin/tours/HARTCO-2026/sections/${section}`, {
		headers: { cookie }
	});
	expect(response.status).toBe(200);
	return (await response.json()) as AdminSectionDraft;
}

function bodyFor(draft: AdminSectionDraft) {
	return { name: draft.section.name, topics: draft.topics };
}

async function adminTours(api: TestApi, cookie: string): Promise<AdminTourListResponse> {
	const response = await api.app.request('/api/admin/tours', { headers: { cookie } });
	expect(response.status).toBe(200);
	return (await response.json()) as AdminTourListResponse;
}

async function review(
	api: TestApi,
	cookie: string,
	section: number,
	draft: AdminSectionDraft
): Promise<Response> {
	return api.app.request(`/api/admin/tours/HARTCO-2026/sections/${section}/review`, {
		method: 'POST',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify(bodyFor(draft))
	});
}

async function save(
	api: TestApi,
	cookie: string,
	section: number,
	draft: AdminSectionDraft,
	resetProgress?: boolean
): Promise<Response> {
	return api.app.request(`/api/admin/tours/HARTCO-2026/sections/${section}`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify({
			...bodyFor(draft),
			...(resetProgress === undefined ? {} : { resetProgress })
		})
	});
}

function milestoneOf(topic: AdminDraftTopic, index = 0): AdminDraftMilestone {
	const milestone = topic.milestones[index];
	expect(milestone).toBeDefined();
	return milestone!;
}

/** Grades every gradeable field of one section-1 topic as a complete card, through the learner route. */
async function gradeTopic(api: TestApi, learnerCookie: string, topicId: number): Promise<void> {
	const cards = await api.app.request('/api/tours/HARTCO-2026/sections/1/cards', {
		headers: { cookie: learnerCookie }
	});
	expect(cards.status).toBe(200);
	const run = (await cards.json()) as SectionRun;
	const card = run.cards.find((candidate) => candidate.id === topicId);
	expect(card).toBeDefined();

	const verdicts = Object.fromEntries(card!.fields.map((field) => [field.key, 'learned']));
	const response = await api.app.request(
		`/api/tours/HARTCO-2026/topics/${topicId}/progress`,
		{
			method: 'POST',
			headers: { cookie: learnerCookie, 'content-type': 'application/json' },
			body: JSON.stringify({ verdicts })
		}
	);
	expect(response.status).toBe(200);
}

/** Seeds Learned verdicts on a specific Milestone without needing a milestone progress route. */
function seedLearned(
	api: TestApi,
	telegramId: number,
	milestoneId: number,
	keys: readonly string[] = ['what']
): void {
	const account = api.db
		.select({ id: accounts.id })
		.from(accounts)
		.where(eq(accounts.telegramId, telegramId))
		.get();
	expect(account).toBeDefined();
	api.db
		.insert(fieldStates)
		.values(
			keys.map((fieldKey) => ({
				accountId: account!.id,
				milestoneId,
				fieldKey,
				value: 'learned' as const,
				gradedAt: api.config.now()
			}))
		)
		.run();
}

function sidesById(api: TestApi): Map<number, string | null> {
	return new Map(
		api.db
			.select({ id: topics.id, side: topics.side })
			.from(topics)
			.all()
			.map((row) => [row.id, row.side])
	);
}

describe('loading a section into the editor', () => {
	it('returns ordered topics with their ordered Milestones and six fields each, without Side', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		const draft = await draftFor(api, cookie);

		expect(draft.section).toEqual({ number: 1, name: 'Example Waterfront' });
		expect(draft.topics).toHaveLength(3);
		expect(draft.topics.map((topic) => topic.name)).toEqual([
			'Sample Ferry Pier',
			'Fictional Clock Tower',
			'Unnamed Statue'
		]);
		expect(draft.topics[0].milestones.map((milestone) => milestone.name)).toEqual([
			'Early Pier',
			'Planned Pier Rebuild'
		]);

		for (const topic of draft.topics) {
			expect(Object.hasOwn(topic, 'side')).toBe(false);
			expect(topic.milestones.length).toBeGreaterThan(0);
			for (const milestone of topic.milestones) {
				expect(milestone.id).toBeGreaterThan(0);
				expect(milestone.fields).toHaveLength(6);
				expect(milestone.fields.map((field) => field.key)).toEqual([...FIELD_KEYS]);
			}
		}

		api.close();
	});

	it('refuses a section that does not exist and a non-admin caller', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learnerCookie = await cookieForLearner(api, LEARNER_ONE);

		const missing = await api.app.request('/api/admin/tours/HARTCO-2026/sections/99', {
			headers: { cookie }
		});
		const forbidden = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1', {
			headers: { cookie: learnerCookie }
		});

		expect(missing.status).toBe(404);
		expect(forbidden.status).toBe(403);
		api.close();
	});
});

describe('the content diff before a save', () => {
	it('reports changed topic and Milestone names, field texts and not-applicable flags', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const [first, second, third] = draft.topics;
		const firstMilestone = milestoneOf(first);
		const secondMilestone = milestoneOf(second);
		const thirdMilestone = milestoneOf(third);

		const previousWhat = firstMilestone.fields[0].text;
		const previousSecondName = second.name;
		const previousMilestoneName = secondMilestone.name;
		firstMilestone.fields[0].text = `${previousWhat} corrected`;
		second.name = 'Renamed topic';
		secondMilestone.name = 'Renamed milestone';
		thirdMilestone.fields[1].notApplicable = true;
		draft.section.name = 'Renamed section';
		draft.topics = [third, second, first];

		const response = await review(api, cookie, 1, draft);
		expect(response.status).toBe(200);
		const result = (await response.json()) as AdminSectionReview;

		expect(result.section).toEqual({
			number: 1,
			previousName: 'Example Waterfront',
			name: 'Renamed section'
		});
		expect(result.reordered).toBe(true);
		expect(result.affectedMilestoneIds).toEqual([]);
		expect(result.affectedLearners).toBe(0);
		expect(Object.hasOwn(result, 'sideChanges')).toBe(false);

		const changed = new Map(result.topics.map((topic) => [topic.id, topic]));
		expect(changed.size).toBe(3);
		expect(changed.get(first.id)?.milestones).toEqual([
			{
				id: firstMilestone.id,
				previousName: firstMilestone.name,
				name: firstMilestone.name,
				fields: [
					{
						key: 'what',
						previousText: previousWhat,
						text: `${previousWhat} corrected`,
						previousNotApplicable: false,
						notApplicable: false
					}
				]
			}
		]);
		expect(changed.get(second.id)?.previousName).toBe(previousSecondName);
		expect(changed.get(second.id)?.name).toBe('Renamed topic');
		expect(changed.get(second.id)?.milestones).toEqual([
			{
				id: secondMilestone.id,
				previousName: previousMilestoneName,
				name: 'Renamed milestone',
				fields: []
			}
		]);
		expect(changed.get(third.id)?.milestones).toEqual([
			{
				id: thirdMilestone.id,
				previousName: thirdMilestone.name,
				name: thirdMilestone.name,
				fields: [
					{
						key: 'when',
						previousText: thirdMilestone.fields[1].text,
						text: thirdMilestone.fields[1].text,
						previousNotApplicable: false,
						notApplicable: true
					}
				]
			}
		]);

		api.close();
	});

	it('treats section, topic and Milestone renames and topic reorder as non-progress changes', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);

		draft.section.name = 'Only the section name moved';
		draft.topics[0].name = 'Renamed topic';
		draft.topics[0].milestones[0].name = 'Renamed milestone';
		draft.topics = [...draft.topics].reverse();

		const response = await review(api, cookie, 1, draft);
		const result = (await response.json()) as AdminSectionReview;

		expect(response.status).toBe(200);
		expect(result.reordered).toBe(true);
		expect(result.affectedMilestoneIds).toEqual([]);
		expect(result.affectedLearners).toBe(0);
		const renamed = result.topics.find((topic) => topic.id === draft.topics[2].id);
		expect(renamed?.milestones).toEqual([
			{
				id: draft.topics[2].milestones[0].id,
				previousName: 'Early Pier',
				name: 'Renamed milestone',
				fields: []
			}
		]);

		api.close();
	});

	it('writes nothing while the review is being shown', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const original = structuredClone(draft);
		draft.topics[0].milestones[0].fields[0].text = 'Only in the draft';

		const preview = await review(api, cookie, 1, draft);
		expect(preview.status).toBe(200);

		const stored = await draftFor(api, cookie);
		expect(stored).toEqual(original);
		expect(stored.topics[0].milestones[0].fields[0].text).not.toBe('Only in the draft');
		api.close();
	});
});

describe('saving a section draft', () => {
	it('writes names, Milestone names, field texts and route order while preserving stored Side', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const [first, second, third] = draft.topics;
		const originalSides = sidesById(api);
		expect(originalSides.get(first.id)).toBe('left');
		expect(originalSides.get(second.id)).toBe('right');
		expect(originalSides.get(third.id)).toBeNull();

		draft.section.name = 'Harbour front';
		first.name = 'Edited first';
		first.milestones[0].name = 'Edited milestone';
		first.milestones[0].fields[0].text = 'Corrected what';
		draft.topics = [third, first, second];

		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);
		const saved = (await response.json()) as AdminSectionSaveResponse;

		expect(saved.ok).toBe(true);
		expect(saved.draft.section.name).toBe('Harbour front');
		expect(saved.draft.topics.map((topic) => topic.id)).toEqual([
			third.id,
			first.id,
			second.id
		]);
		expect(saved.draft.topics.map((topic) => topic.name)).toEqual([
			third.name,
			'Edited first',
			second.name
		]);
		expect(saved.draft.topics[1].milestones[0].name).toBe('Edited milestone');
		expect(saved.draft.topics[1].milestones[0].fields[0].text).toBe('Corrected what');
		expect(sidesById(api)).toEqual(originalSides);

		const reread = await draftFor(api, cookie);
		expect(reread.section.name).toBe('Harbour front');
		expect(reread.topics.map((topic) => topic.id)).toEqual([third.id, first.id, second.id]);
		expect(reread.topics[1].milestones[0].name).toBe('Edited milestone');

		api.close();
	});

	it('ignores a Side sent in a draft body and keeps the stored values', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const originalSides = sidesById(api);
		const topicsWithSide = draft.topics.map((topic) => ({ ...topic, side: 'right' }));

		const response = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1', {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ name: draft.section.name, topics: topicsWithSide })
		});

		expect(response.status).toBe(200);
		const saved = (await response.json()) as AdminSectionSaveResponse;
		expect(saved.draft.topics.every((topic) => !Object.hasOwn(topic, 'side'))).toBe(true);
		expect(sidesById(api)).toEqual(originalSides);
		api.close();
	});

	it('hides a field marked not applicable from cards and from progress counts', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const first = draft.topics[0];

		draft.topics[0].milestones[0].fields[0].notApplicable = true;

		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);

		const cards = await api.app.request('/api/tours/HARTCO-2026/sections/1/cards', {
			headers: { cookie }
		});
		const run = (await cards.json()) as SectionRun;
		const firstCard = run.cards.find((card) => card.id === first.id);
		expect(firstCard?.fields.map((field) => field.key)).toEqual(['when', 'where', 'how']);

		const home = await getHome(api, cookie);
		const body = (await home.json()) as HomeResponse;
		const sectionOne = body.sections.find((section) => section.number === 1);
		expect(sectionOne?.untouched).toBe(8);

		api.close();
	});

	it('rejects a draft without six distinct fields on a Milestone or with a missing topic', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const original = await draftFor(api, cookie);

		const fiveFields = structuredClone(original);
		fiveFields.topics[0].milestones[0].fields.pop();
		const missingField = await save(api, cookie, 1, fiveFields);

		const duplicateField = structuredClone(original);
		const fields = duplicateField.topics[0].milestones[0].fields;
		fields[1].key = fields[0].key;
		const duplicate = await save(api, cookie, 1, duplicateField);

		const missingTopic = structuredClone(original);
		missingTopic.topics.pop();
		const absentTopic = await save(api, cookie, 1, missingTopic);

		expect(missingField.status).toBe(400);
		expect(duplicate.status).toBe(400);
		expect(absentTopic.status).toBe(400);

		const stored = await draftFor(api, cookie);
		expect(stored).toEqual(original);
		api.close();
	});

	it('refuses added, deleted, duplicated, reordered or cross-Tour Topics and Milestones', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		persistContent({
			db: api.db,
			content: parseContent(
				fixtureText
					.replace('tour_alias: HARTCO-2026', 'tour_alias: OTHER-2026')
					.replace('name: HARTCO-2026', 'name: OTHER-2026')
			)
		});
		const otherResponse = await api.app.request('/api/admin/tours/OTHER-2026/sections/1', {
			headers: { cookie }
		});
		expect(otherResponse.status).toBe(200);
		const other = (await otherResponse.json()) as AdminSectionDraft;
		const original = await draftFor(api, cookie);

		const addedMilestone = structuredClone(original);
		const firstMilestone = milestoneOf(addedMilestone.topics[0]);
		addedMilestone.topics[0].milestones.push({
			...structuredClone(firstMilestone),
			id: 999999,
			name: 'Added milestone'
		});
		const added = await save(api, cookie, 1, addedMilestone);

		const deletedMilestone = structuredClone(original);
		deletedMilestone.topics[0].milestones.pop();
		const deleted = await save(api, cookie, 1, deletedMilestone);

		const duplicatedMilestone = structuredClone(original);
		duplicatedMilestone.topics[0].milestones.push(
			structuredClone(milestoneOf(duplicatedMilestone.topics[0]))
		);
		const duplicated = await save(api, cookie, 1, duplicatedMilestone);
		const duplicatedReview = await review(api, cookie, 1, duplicatedMilestone);

		const reorderedMilestones = structuredClone(original);
		reorderedMilestones.topics[0].milestones.reverse();
		const reordered = await save(api, cookie, 1, reorderedMilestones);

		const otherMilestone = structuredClone(milestoneOf(other.topics[0]));
		const crossTourMilestone = structuredClone(original);
		crossTourMilestone.topics[0].milestones[0] = otherMilestone;
		const borrowedMilestone = await save(api, cookie, 1, crossTourMilestone);

		const crossTourTopic = structuredClone(original);
		crossTourTopic.topics[0] = structuredClone(other.topics[0]);
		const borrowedTopic = await save(api, cookie, 1, crossTourTopic);

		for (const response of [
			added,
			deleted,
			duplicated,
			duplicatedReview,
			reordered,
			borrowedMilestone,
			borrowedTopic
		]) {
			expect(response.status).toBe(400);
		}

		expect(await draftFor(api, cookie)).toEqual(original);
		api.close();
	});
});

describe('refusing a save that would invalidate progress', () => {
	it('returns 409 with affected Milestone ids and learner count, and writes nothing', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const first = draft.topics[0];
		const firstMilestone = milestoneOf(first);

		const learnerOne = await cookieForLearner(api, LEARNER_ONE);
		const learnerTwo = await cookieForLearner(api, LEARNER_TWO);
		await gradeTopic(api, learnerOne, first.id);
		await gradeTopic(api, learnerTwo, first.id);

		const originalText = firstMilestone.fields[0].text;
		const originalSecondText = draft.topics[1].milestones[0].fields[0].text;
		firstMilestone.fields[0].text = `${originalText} corrected`;
		draft.topics[1].milestones[0].fields[0].text = `${originalSecondText} corrected`;

		const preview = await review(api, cookie, 1, draft);
		expect(preview.status).toBe(200);
		const reviewed = (await preview.json()) as AdminSectionReview;
		expect(reviewed.topics).toHaveLength(2);
		expect(reviewed.affectedMilestoneIds).toEqual([firstMilestone.id]);
		expect(reviewed.affectedLearners).toBe(2);

		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(409);
		const conflict = (await response.json()) as AdminProgressConflict;

		expect(conflict.error).toBe('progress-affected');
		expect(conflict.affectedMilestoneIds).toEqual([firstMilestone.id]);
		expect(conflict.affectedLearners).toBe(2);
		expect(conflict.review.topics).toHaveLength(2);
		expect(conflict.review.topics[0].id).toBe(first.id);

		const stored = await draftFor(api, cookie);
		expect(stored.topics[0].milestones[0].fields[0].text).toBe(originalText);
		expect(stored.topics[1].milestones[0].fields[0].text).toBe(originalSecondText);
		expect(api.db.select().from(fieldStates).all()).toHaveLength(8);

		api.close();
	});

	it('writes a change to a Milestone without any field state', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const graded = draft.topics[0];
		const untouched = draft.topics[1];

		const learner = await cookieForLearner(api, LEARNER_ONE);
		await gradeTopic(api, learner, graded.id);

		untouched.milestones[0].fields[2].text = 'A corrected where';

		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);

		const stored = await draftFor(api, cookie);
		expect(stored.topics[1].milestones[0].fields[2].text).toBe('A corrected where');
		expect(stored.topics[0].milestones[0].fields[0].text).toBe(
			graded.milestones[0].fields[0].text
		);
		api.close();
	});
});

describe('choosing Keep or Reset after a refused save', () => {
	async function conflictedDraft(api: TestApi, cookie: string) {
		const draft = await draftFor(api, cookie);
		draft.topics[0].milestones[0].fields[0].text =
			`${draft.topics[0].milestones[0].fields[0].text} corrected`;
		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(409);
		return draft;
	}

	it('writes the change on Keep and leaves every field state untouched', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learnerOne = await cookieForLearner(api, LEARNER_ONE);
		const learnerTwo = await cookieForLearner(api, LEARNER_TWO);
		const draft = await draftFor(api, cookie);
		await gradeTopic(api, learnerOne, draft.topics[0].id);
		await gradeTopic(api, learnerTwo, draft.topics[0].id);

		const conflicted = await conflictedDraft(api, cookie);
		const response = await save(api, cookie, 1, conflicted, false);
		expect(response.status).toBe(200);

		const stored = await draftFor(api, cookie);
		expect(stored.topics[0].milestones[0].fields[0].text).toBe(
			conflicted.topics[0].milestones[0].fields[0].text
		);
		expect(api.db.select().from(fieldStates).all()).toHaveLength(8);
		api.close();
	});

	it('writes the change on Reset and clears only the affected Milestones for every learner', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learnerOne = await cookieForLearner(api, LEARNER_ONE);
		const learnerTwo = await cookieForLearner(api, LEARNER_TWO);
		const draft = await draftFor(api, cookie);
		const affected = draft.topics[0];
		const unaffected = draft.topics[1];
		await gradeTopic(api, learnerOne, affected.id);
		await gradeTopic(api, learnerOne, unaffected.id);
		await gradeTopic(api, learnerTwo, affected.id);
		await gradeTopic(api, learnerTwo, unaffected.id);
		expect(api.db.select().from(fieldStates).all()).toHaveLength(14);

		const conflicted = await conflictedDraft(api, cookie);
		const response = await save(api, cookie, 1, conflicted, true);
		expect(response.status).toBe(200);

		const stored = await draftFor(api, cookie);
		expect(stored.topics[0].milestones[0].fields[0].text).toBe(
			conflicted.topics[0].milestones[0].fields[0].text
		);

		const remaining = api.db.select().from(fieldStates).all();
		expect(remaining).toHaveLength(6);
		expect(
			remaining.every(
				(state) => state.milestoneId === milestoneForTopic(api, unaffected.id).id
			)
		).toBe(true);

		const home = await getHome(api, learnerOne);
		const body = (await home.json()) as HomeResponse;
		const sectionOne = body.sections.find((section) => section.number === 1);
		expect(sectionOne).toMatchObject({ learned: 3, unlearned: 0, untouched: 6 });
		api.close();
	});

	it('resets only changed Milestones that carry verdicts, keeping sibling Milestones in the same Topic', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learnerOne = await cookieForLearner(api, LEARNER_ONE);
		const learnerTwo = await cookieForLearner(api, LEARNER_TWO);
		const initial = await draftFor(api, cookie);
		const siblingId = milestoneOf(initial.topics[0], 1).id;
		api.db
			.update(milestoneFields)
			.set({ text: 'Sibling fact.' })
			.where(
				and(
					eq(milestoneFields.milestoneId, siblingId),
					eq(milestoneFields.key, 'what')
				)
			)
			.run();
		const draft = await draftFor(api, cookie);
		const topic = draft.topics[0];
		const primary = milestoneOf(topic, 0);
		const sibling = milestoneOf(topic, 1);
		const otherMilestone = milestoneOf(draft.topics[1]);

		seedLearned(api, LEARNER_ONE, primary.id, ['what']);
		seedLearned(api, LEARNER_TWO, primary.id, ['what']);
		seedLearned(api, LEARNER_ONE, sibling.id, ['what']);
		seedLearned(api, LEARNER_TWO, otherMilestone.id, ['what']);

		primary.fields[0].text = `${primary.fields[0].text} corrected`;
		const preview = await review(api, cookie, 1, draft);
		expect(preview.status).toBe(200);
		const reviewed = (await preview.json()) as AdminSectionReview;
		expect(reviewed.affectedMilestoneIds).toEqual([primary.id]);
		expect(reviewed.affectedLearners).toBe(2);

		const response = await save(api, cookie, 1, draft, true);
		expect(response.status).toBe(200);

		const remaining = api.db.select().from(fieldStates).all();
		expect(remaining.map((state) => state.milestoneId).sort()).toEqual(
			[sibling.id, otherMilestone.id].sort()
		);
		expect(remaining.some((state) => state.milestoneId === primary.id)).toBe(false);
		expect(remaining.some((state) => state.milestoneId === sibling.id)).toBe(true);
		api.close();
	});

	it('never prompts for reorder, section rename, topic rename or Milestone rename', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learner = await cookieForLearner(api, LEARNER_ONE);
		const draft = await draftFor(api, cookie);
		await gradeTopic(api, learner, draft.topics[0].id);

		draft.section.name = 'Renamed while graded';
		draft.topics[0].name = 'Renamed topic while graded';
		draft.topics[0].milestones[0].name = 'Renamed milestone while graded';
		draft.topics = [...draft.topics].reverse();

		const preview = await review(api, cookie, 1, draft);
		expect(preview.status).toBe(200);
		const reviewed = (await preview.json()) as AdminSectionReview;
		expect(reviewed.affectedMilestoneIds).toEqual([]);
		expect(reviewed.affectedLearners).toBe(0);

		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);

		const stored = await draftFor(api, cookie);
		expect(stored.section.name).toBe('Renamed while graded');
		const renamedTopic = stored.topics.find((topic) => topic.id === draft.topics[2].id);
		expect(renamedTopic?.name).toBe('Renamed topic while graded');
		expect(renamedTopic?.milestones[0].name).toBe('Renamed milestone while graded');
		expect(stored.topics.map((topic) => topic.id)).toEqual(
			draft.topics.map((topic) => topic.id)
		);
		expect(api.db.select().from(fieldStates).all()).toHaveLength(4);
		api.close();
	});

	it('rejects a reset choice that is not a boolean', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		draft.topics[0].milestones[0].fields[0].text =
			`${draft.topics[0].milestones[0].fields[0].text} corrected`;

		const response = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1', {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ ...bodyFor(draft), resetProgress: 'yes' })
		});

		expect(response.status).toBe(400);
		expect((await draftFor(api, cookie)).topics[0].milestones[0].fields[0].text).not.toBe(
			draft.topics[0].milestones[0].fields[0].text
		);
		api.close();
	});
});

describe('marking a Tour Admin-touched', () => {
	function adminTouched(api: TestApi): boolean | undefined {
		return api.db
			.select({ adminTouched: tours.adminTouched })
			.from(tours)
			.where(eq(tours.id, tourIdFor(api)))
			.get()?.adminTouched;
	}

	async function expectAdminTouched(
		api: TestApi,
		cookie: string,
		expected: boolean
	): Promise<void> {
		expect(adminTouched(api)).toBe(expected);
		const list = await adminTours(api, cookie);
		expect(list.tours.find((tour) => tour.alias === 'HARTCO-2026')?.adminTouched).toBe(
			expected
		);
	}

	it('sets the flag on a Section draft save that changes Section content', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		await expectAdminTouched(api, cookie, false);

		draft.section.name = 'Renamed section';
		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);
		await expectAdminTouched(api, cookie, true);
		api.close();
	});

	it('sets the flag on a Topic edit', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		await expectAdminTouched(api, cookie, false);

		draft.topics[0].name = 'Renamed topic';
		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);
		await expectAdminTouched(api, cookie, true);
		api.close();
	});

	it('sets the flag on a Milestone edit', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		await expectAdminTouched(api, cookie, false);

		const milestone = milestoneOf(draft.topics[0]);
		milestone.name = 'Renamed milestone';
		milestone.fields[0].text = 'Corrected milestone fact.';
		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);
		await expectAdminTouched(api, cookie, true);
		api.close();
	});

	it('sets the flag on a Topic reorder', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		await expectAdminTouched(api, cookie, false);

		const orderResponse = await api.app.request(
			'/api/admin/tours/HARTCO-2026/sections/1/order',
			{
				method: 'PUT',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ topicIds: draft.topics.map((topic) => topic.id).reverse() })
			}
		);
		expect(orderResponse.status).toBe(200);
		await expectAdminTouched(api, cookie, true);
		api.close();
	});

	it('sets the flag on a no-op save and a no-op reorder', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const tourId = tourIdFor(api);

		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(200);
		await expectAdminTouched(api, cookie, true);

		api.db.update(tours).set({ adminTouched: false }).where(eq(tours.id, tourId)).run();
		const orderResponse = await api.app.request(
			'/api/admin/tours/HARTCO-2026/sections/1/order',
			{
				method: 'PUT',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ topicIds: draft.topics.map((topic) => topic.id) })
			}
		);
		expect(orderResponse.status).toBe(200);
		await expectAdminTouched(api, cookie, true);
		api.close();
	});

	it('does not set the flag on review-only requests', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		draft.topics[0].milestones[0].fields[0].text = 'Only in the reviewed draft';

		const preview = await review(api, cookie, 1, draft);
		expect(preview.status).toBe(200);
		await expectAdminTouched(api, cookie, false);

		const invalid = structuredClone(draft);
		invalid.topics[0].milestones[0].fields.pop();
		const rejected = await review(api, cookie, 1, invalid);
		expect(rejected.status).toBe(400);
		await expectAdminTouched(api, cookie, false);
		api.close();
	});

	it('does not set the flag on rejected saves or reorders', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const original = await draftFor(api, cookie);

		const missingField = structuredClone(original);
		missingField.topics[0].milestones[0].fields.pop();
		expect((await save(api, cookie, 1, missingField)).status).toBe(400);

		const missingTopic = structuredClone(original);
		missingTopic.topics.pop();
		expect((await save(api, cookie, 1, missingTopic)).status).toBe(400);

		expect((await save(api, cookie, 999, original)).status).toBe(404);

		const invalidReset = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1', {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ ...bodyFor(original), resetProgress: 'yes' })
		});
		expect(invalidReset.status).toBe(400);

		const badOrder = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1/order', {
			method: 'PUT',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ topicIds: [original.topics[0].id, original.topics[0].id] })
		});
		expect(badOrder.status).toBe(400);

		const malformedOrder = await api.app.request(
			'/api/admin/tours/HARTCO-2026/sections/1/order',
			{
				method: 'PUT',
				headers: { cookie, 'content-type': 'application/json' },
				body: JSON.stringify({ topicIds: 'all' })
			}
		);
		expect(malformedOrder.status).toBe(400);

		const learner = await cookieForLearner(api, LEARNER_ONE);
		const nonAdmin = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1', {
			method: 'PUT',
			headers: { cookie: learner, 'content-type': 'application/json' },
			body: JSON.stringify(bodyFor(original))
		});
		expect(nonAdmin.status).toBe(403);

		await expectAdminTouched(api, cookie, false);
		expect(await draftFor(api, cookie)).toEqual(original);
		api.close();
	});

	it('does not set the flag when a save is refused because progress is affected', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const first = draft.topics[0];
		const firstMilestone = milestoneOf(first);

		const learner = await cookieForLearner(api, LEARNER_ONE);
		await gradeTopic(api, learner, first.id);
		firstMilestone.fields[0].text = `${firstMilestone.fields[0].text} corrected`;

		const response = await save(api, cookie, 1, draft);
		expect(response.status).toBe(409);
		await expectAdminTouched(api, cookie, false);
		api.close();
	});
});
