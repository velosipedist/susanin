import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
	FIELD_KEYS,
	isFieldKey,
	type AdminDraftField,
	type AdminDraftMilestone,
	type AdminDraftTopic,
	type AdminFieldDiff,
	type AdminMilestoneDiff,
	type AdminSectionDiff,
	type AdminSectionDraft,
	type AdminSectionDraftBody,
	type AdminSectionReview,
	type AdminSectionSaveBody,
	type AdminTopicDiff,
	type FieldKey
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { fieldStates, milestoneFields, milestones, sections, topics, tours } from './db/schema';

const fieldDraftSchema = z.object({
	key: z.enum(FIELD_KEYS),
	text: z.string(),
	notApplicable: z.boolean()
});

const milestoneDraftSchema = z.object({
	id: z.number().int().positive(),
	name: z.string().trim().min(1).max(200),
	fields: z.array(fieldDraftSchema).length(FIELD_KEYS.length)
});

const topicDraftSchema = z.object({
	id: z.number().int().positive(),
	name: z.string().trim().min(1).max(200),
	milestones: z.array(milestoneDraftSchema).max(500)
});

/**
 * The editor's save body. Every topic carries its ordered Milestones and every
 * Milestone carries exactly six distinct canonical fields; anything else is
 * refused before it can reach the database.
 */
export const sectionDraftBodySchema = z
	.object({
		name: z.string().trim().min(1).max(200),
		topics: z.array(topicDraftSchema).max(500),
		resetProgress: z.boolean().optional()
	})
	.superRefine((draft, ctx) => {
		const seenTopicIds = new Set<number>();
		const seenMilestoneIds = new Set<number>();

		for (const [topicIndex, topic] of draft.topics.entries()) {
			if (seenTopicIds.has(topic.id)) {
				ctx.addIssue({
					code: 'custom',
					path: ['topics', topicIndex, 'id'],
					message: 'duplicate topic id'
				});
			}
			seenTopicIds.add(topic.id);

			for (const [milestoneIndex, milestone] of topic.milestones.entries()) {
				if (seenMilestoneIds.has(milestone.id)) {
					ctx.addIssue({
						code: 'custom',
						path: ['topics', topicIndex, 'milestones', milestoneIndex, 'id'],
						message: 'duplicate milestone id'
					});
				}
				seenMilestoneIds.add(milestone.id);

				const keys = new Set(milestone.fields.map((field) => field.key));
				if (keys.size !== FIELD_KEYS.length) {
					ctx.addIssue({
						code: 'custom',
						path: ['topics', topicIndex, 'milestones', milestoneIndex, 'fields'],
						message: 'exactly six distinct fields are required'
					});
				}
			}
		}
	});

/** Reads one Tour's section with its ordered topics and ordered Milestones. */
export function loadSectionDraft(
	db: SusaninDatabase,
	tourId: number,
	sectionNumber: number
): AdminSectionDraft | null {
	const section = db
		.select({ number: sections.number, name: sections.name })
		.from(sections)
		.where(and(eq(sections.tourId, tourId), eq(sections.number, sectionNumber)))
		.get();
	if (!section) return null;

	const topicRows = db
		.select({
			id: topics.id,
			name: topics.name
		})
		.from(topics)
		.where(and(eq(topics.tourId, tourId), eq(topics.sectionNumber, sectionNumber)))
		.orderBy(topics.position)
		.all();

	if (topicRows.length === 0) {
		return { section, topics: [] };
	}

	const milestoneRows = db
		.select({
			id: milestones.id,
			topicId: milestones.topicId,
			name: milestones.name
		})
		.from(milestones)
		.where(
			inArray(
				milestones.topicId,
				topicRows.map((topic) => topic.id)
			)
		)
		.orderBy(milestones.topicId, milestones.position)
		.all();

	const milestoneIds = milestoneRows.map((milestone) => milestone.id);
	const fieldRows =
		milestoneIds.length === 0
			? []
			: db
					.select({
						milestoneId: milestoneFields.milestoneId,
						key: milestoneFields.key,
						text: milestoneFields.text,
						notApplicable: milestoneFields.notApplicable
					})
					.from(milestoneFields)
					.where(inArray(milestoneFields.milestoneId, milestoneIds))
					.all();

	const fieldsByMilestone = new Map<number, Map<FieldKey, AdminDraftField>>();
	for (const row of fieldRows) {
		if (!isFieldKey(row.key)) continue;

		let fields = fieldsByMilestone.get(row.milestoneId);
		if (!fields) {
			fields = new Map();
			fieldsByMilestone.set(row.milestoneId, fields);
		}
		fields.set(row.key, {
			key: row.key,
			text: row.text,
			notApplicable: row.notApplicable
		});
	}

	const milestonesByTopic = new Map<number, AdminDraftMilestone[]>();
	for (const row of milestoneRows) {
		const fields = fieldsByMilestone.get(row.id);
		const milestone: AdminDraftMilestone = {
			id: row.id,
			name: row.name,
			fields: FIELD_KEYS.map(
				(key): AdminDraftField => fields?.get(key) ?? { key, text: '', notApplicable: false }
			)
		};

		let list = milestonesByTopic.get(row.topicId);
		if (!list) {
			list = [];
			milestonesByTopic.set(row.topicId, list);
		}
		list.push(milestone);
	}

	return {
		section,
		topics: topicRows.map((topic) => ({
			id: topic.id,
			name: topic.name,
			milestones: milestonesByTopic.get(topic.id) ?? []
		}))
	};
}

/**
 * Reads the section draft of one Tour that owns one topic. The topic detail
 * route knows only the Tour alias and topic id, so this resolves its section
 * before returning the draft.
 */
export function loadTopicSectionDraft(
	db: SusaninDatabase,
	tourId: number,
	topicId: number
): AdminSectionDraft | null {
	const topic = db
		.select({ sectionNumber: topics.sectionNumber })
		.from(topics)
		.where(and(eq(topics.tourId, tourId), eq(topics.id, topicId)))
		.get();
	if (!topic) return null;

	return loadSectionDraft(db, tourId, topic.sectionNumber);
}

/**
 * A save carries the section's full topic list, so the draft must name exactly
 * the stored topics and, for each topic, exactly its stored Milestones in
 * order. Installation owns both lifecycles, so an admin save must never add,
 * delete, duplicate, reorder or borrow an entity from another Topic or Tour.
 */
export function draftMatchesStoredTopics(
	stored: AdminSectionDraft,
	draft: AdminSectionDraftBody
): boolean {
	if (stored.topics.length !== draft.topics.length) return false;

	const storedById = new Map(stored.topics.map((topic) => [topic.id, topic]));
	const draftTopicIds = new Set(draft.topics.map((topic) => topic.id));
	if (draftTopicIds.size !== draft.topics.length) return false;

	for (const topic of draft.topics) {
		const previous = storedById.get(topic.id);
		if (!previous) return false;
		if (previous.milestones.length !== topic.milestones.length) return false;

		const milestoneIds = new Set(topic.milestones.map((milestone) => milestone.id));
		if (milestoneIds.size !== topic.milestones.length) return false;
		if (
			!previous.milestones.every(
				(milestone, index) => milestone.id === topic.milestones[index]?.id
			)
		) {
			return false;
		}
	}

	return true;
}

/**
 * Content changes are a Milestone's field text or its not-applicable flag.
 * Reorder, section/topic/Milestone renames are reported but never prompt about
 * progress.
 */
export function diffSectionDraft(
	stored: AdminSectionDraft,
	draft: AdminSectionDraftBody
): AdminSectionDiff {
	const previousById = new Map(stored.topics.map((topic) => [topic.id, topic]));
	const changedTopics: AdminTopicDiff[] = [];

	for (const topic of draft.topics) {
		const previous = previousById.get(topic.id);
		if (!previous) continue;

		const changedMilestones = diffTopicMilestones(previous.milestones, topic.milestones);
		if (previous.name !== topic.name || changedMilestones.length > 0) {
			changedTopics.push({
				id: topic.id,
				previousName: previous.name,
				name: topic.name,
				milestones: changedMilestones
			});
		}
	}

	return {
		section: {
			number: stored.section.number,
			previousName: stored.section.name,
			name: draft.name
		},
		topics: changedTopics,
		reordered: !sameOrder(stored.topics, draft.topics)
	};
}

function diffTopicMilestones(
	previous: readonly AdminDraftMilestone[],
	next: readonly AdminDraftMilestone[]
): AdminMilestoneDiff[] {
	const previousById = new Map(previous.map((milestone) => [milestone.id, milestone]));
	const changed: AdminMilestoneDiff[] = [];

	for (const milestone of next) {
		const before = previousById.get(milestone.id);
		if (!before) continue;

		const fields = diffFields(before.fields, milestone.fields);
		if (before.name !== milestone.name || fields.length > 0) {
			changed.push({
				id: milestone.id,
				previousName: before.name,
				name: milestone.name,
				fields
			});
		}
	}

	return changed;
}

function diffFields(
	previous: readonly AdminDraftField[],
	next: readonly AdminDraftField[]
): AdminFieldDiff[] {
	const previousByKey = new Map(previous.map((field) => [field.key, field]));
	const nextByKey = new Map(next.map((field) => [field.key, field]));
	const changed: AdminFieldDiff[] = [];

	for (const key of FIELD_KEYS) {
		const before = previousByKey.get(key);
		const after = nextByKey.get(key);
		if (!before || !after) continue;

		if (before.text !== after.text || before.notApplicable !== after.notApplicable) {
			changed.push({
				key,
				previousText: before.text,
				text: after.text,
				previousNotApplicable: before.notApplicable,
				notApplicable: after.notApplicable
			});
		}
	}

	return changed;
}

function sameOrder(previous: readonly AdminDraftTopic[], next: readonly AdminDraftTopic[]): boolean {
	if (previous.length !== next.length) return false;
	return previous.every((topic, index) => topic.id === next[index]?.id);
}

/**
 * The changed Milestones that already carry at least one verdict, plus the
 * number of distinct accounts holding those verdicts.
 */
export function loadAffectedProgress(
	db: SusaninDatabase,
	milestoneIds: readonly number[]
): { affectedMilestoneIds: number[]; affectedLearners: number } {
	if (milestoneIds.length === 0) {
		return { affectedMilestoneIds: [], affectedLearners: 0 };
	}

	const rows = db
		.select({
			milestoneId: fieldStates.milestoneId,
			accountId: fieldStates.accountId
		})
		.from(fieldStates)
		.where(inArray(fieldStates.milestoneId, [...milestoneIds]))
		.all();

	const affectedMilestoneIds = new Set<number>();
	const affectedAccounts = new Set<number>();

	for (const row of rows) {
		affectedMilestoneIds.add(row.milestoneId);
		affectedAccounts.add(row.accountId);
	}

	return {
		affectedMilestoneIds: [...affectedMilestoneIds].sort((left, right) => left - right),
		affectedLearners: affectedAccounts.size
	};
}

/** The diff plus the progress it would invalidate, computed without writing. */
export function reviewSectionDraft(
	db: SusaninDatabase,
	stored: AdminSectionDraft,
	draft: AdminSectionDraftBody
): AdminSectionReview {
	const diff = diffSectionDraft(stored, draft);
	const changedContentMilestoneIds = diff.topics.flatMap((topic) =>
		topic.milestones
			.filter((milestone) => milestone.fields.length > 0)
			.map((milestone) => milestone.id)
	);
	return {
		...diff,
		...loadAffectedProgress(db, changedContentMilestoneIds)
	};
}

export type SaveSectionResult =
	| { status: 'ok'; draft: AdminSectionDraft }
	| { status: 'not-found' }
	| { status: 'invalid-topics' }
	| { status: 'progress-affected'; review: AdminSectionReview };

/**
 * Diffs the full draft and writes it only when no changed Milestone carries a
 * verdict, or when the caller has explicitly chosen Keep or Reset after the
 * 409. Reset removes the affected Milestones' verdicts for every account; Keep
 * writes the content and leaves every verdict alone.
 */
export function saveSectionDraft(
	db: SusaninDatabase,
	tourId: number,
	sectionNumber: number,
	draft: AdminSectionSaveBody
): SaveSectionResult {
	const stored = loadSectionDraft(db, tourId, sectionNumber);
	if (!stored) return { status: 'not-found' };
	if (!draftMatchesStoredTopics(stored, draft)) return { status: 'invalid-topics' };

	const review = reviewSectionDraft(db, stored, draft);
	if (review.affectedMilestoneIds.length > 0 && draft.resetProgress === undefined) {
		return { status: 'progress-affected', review };
	}

	const resetMilestoneIds = draft.resetProgress === true ? review.affectedMilestoneIds : [];
	writeSectionDraft(db, tourId, sectionNumber, draft, resetMilestoneIds);
	const saved = loadSectionDraft(db, tourId, sectionNumber);
	if (!saved) return { status: 'not-found' };

	return { status: 'ok', draft: saved };
}

/** Locates one Topic within a Tour and Section, so updates cannot cross either. */
function topicInSection(tourId: number, sectionNumber: number, topicId: number) {
	return and(
		eq(topics.tourId, tourId),
		eq(topics.sectionNumber, sectionNumber),
		eq(topics.id, topicId)
	);
}

/**
 * Writes a whole section in one transaction. Topic positions move through
 * negatives first so the unique (section, position) index never sees two equal
 * values during a reorder. Stored Side values and Milestone positions are
 * never exposed or changed. Every successful write marks the Tour
 * Admin-touched. When `resetMilestoneIds` is given, every verdict on those
 * Milestones is deleted for every account in the same transaction.
 */
export function writeSectionDraft(
	db: SusaninDatabase,
	tourId: number,
	sectionNumber: number,
	draft: AdminSectionDraftBody,
	resetMilestoneIds: readonly number[] = []
): void {
	db.transaction((tx) => {
		if (resetMilestoneIds.length > 0) {
			tx.delete(fieldStates)
				.where(inArray(fieldStates.milestoneId, [...resetMilestoneIds]))
				.run();
		}

		tx.update(tours).set({ adminTouched: true }).where(eq(tours.id, tourId)).run();

		tx.update(sections)
			.set({ name: draft.name })
			.where(and(eq(sections.tourId, tourId), eq(sections.number, sectionNumber)))
			.run();

		for (const [index, topic] of draft.topics.entries()) {
			tx.update(topics)
				.set({ position: -(index + 1) })
				.where(topicInSection(tourId, sectionNumber, topic.id))
				.run();
		}

		const allowedTopics = new Set(
			tx
				.select({ id: topics.id })
				.from(topics)
				.where(and(eq(topics.tourId, tourId), eq(topics.sectionNumber, sectionNumber)))
				.all()
				.map((topic) => topic.id)
		);
		const topicIds = [...allowedTopics];
		const milestoneTopicById = new Map<number, number>();
		if (topicIds.length > 0) {
			for (const row of tx
				.select({ id: milestones.id, topicId: milestones.topicId })
				.from(milestones)
				.where(inArray(milestones.topicId, topicIds))
				.all()) {
				milestoneTopicById.set(row.id, row.topicId);
			}
		}

		for (const [index, topic] of draft.topics.entries()) {
			if (!allowedTopics.has(topic.id)) continue;

			tx.update(topics)
				.set({ position: index + 1, name: topic.name })
				.where(topicInSection(tourId, sectionNumber, topic.id))
				.run();

			for (const milestone of topic.milestones) {
				if (milestoneTopicById.get(milestone.id) !== topic.id) continue;

				tx.update(milestones)
					.set({ name: milestone.name })
					.where(
						and(eq(milestones.id, milestone.id), eq(milestones.topicId, topic.id))
					)
					.run();

				for (const field of milestone.fields) {
					tx.update(milestoneFields)
						.set({ text: field.text, notApplicable: field.notApplicable })
						.where(
							and(
								eq(milestoneFields.milestoneId, milestone.id),
								eq(milestoneFields.key, field.key)
							)
						)
						.run();
				}
			}
		}
	});
}

export type ReorderTopicsResult =
	| { status: 'ok'; draft: AdminSectionDraft }
	| { status: 'not-found' }
	| { status: 'invalid-topics' };

/**
 * Writes a dragged order immediately. Only the stored topics may appear, once
 * each; no content is read from the caller, so this can never prompt about
 * progress or publish an unsaved field edit.
 */
export function reorderSectionTopics(
	db: SusaninDatabase,
	tourId: number,
	sectionNumber: number,
	topicIds: readonly number[]
): ReorderTopicsResult {
	const stored = loadSectionDraft(db, tourId, sectionNumber);
	if (!stored) return { status: 'not-found' };

	const storedIds = new Set(stored.topics.map((topic) => topic.id));
	const postedIds = new Set(topicIds);
	if (
		topicIds.length !== stored.topics.length ||
		postedIds.size !== topicIds.length ||
		!topicIds.every((id) => storedIds.has(id))
	) {
		return { status: 'invalid-topics' };
	}

	const byId = new Map(stored.topics.map((topic) => [topic.id, topic]));
	const ordered = topicIds.map((id) => byId.get(id) as AdminDraftTopic);

	writeSectionDraft(db, tourId, sectionNumber, {
		name: stored.section.name,
		topics: ordered
	});

	const draft = loadSectionDraft(db, tourId, sectionNumber);
	return draft ? { status: 'ok', draft } : { status: 'not-found' };
}
