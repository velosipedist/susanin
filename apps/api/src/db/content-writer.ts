import { and, eq } from 'drizzle-orm';
import { FIELD_KEYS } from '@susanin/shared';
import { LEGACY_MILESTONE_NAME, type ContentSection } from '../content';
import type { SusaninDatabase } from './index';
import { milestoneFields, milestones, sections, topics } from './schema';

/** Any write surface shared by a database and its transaction. */
export type ContentWriter = Pick<SusaninDatabase, 'delete' | 'insert' | 'update'>;

/** Upserts one Section row by Tour and number; the file's name wins. */
export function upsertSection(tx: ContentWriter, tourId: number, section: ContentSection): void {
	tx.insert(sections)
		.values({ tourId, number: section.number, name: section.name })
		.onConflictDoUpdate({
			target: [sections.tourId, sections.number],
			set: { name: section.name }
		})
		.run();
}

/**
 * Inserts one Section's Topics in array order. Each Topic receives one legacy
 * Overview Milestone whose trigger supplies the six Fields, which are then
 * written with the Content Topic's text and not-applicable flags.
 */
export function insertSectionTopics(
	tx: ContentWriter,
	tourId: number,
	section: ContentSection
): void {
	for (const [index, topic] of section.topics.entries()) {
		const insertedTopic = tx
			.insert(topics)
			.values({
				tourId,
				sectionNumber: section.number,
				position: index + 1,
				name: topic.name,
				side: topic.side
			})
			.returning({ id: topics.id })
			.get();

		if (!insertedTopic) {
			throw new Error(`Could not insert section ${section.number}: ${topic.name}.`);
		}

		const milestone = tx
			.insert(milestones)
			.values({
				topicId: insertedTopic.id,
				position: 1,
				name: LEGACY_MILESTONE_NAME
			})
			.returning({ id: milestones.id })
			.get();

		if (!milestone) {
			throw new Error(`Could not insert Milestone for Topic ${topic.name}.`);
		}

		for (const key of FIELD_KEYS) {
			const field = topic.fields[key];
			tx.update(milestoneFields)
				.set({ text: field.text, notApplicable: field.notApplicable })
				.where(
					and(eq(milestoneFields.milestoneId, milestone.id), eq(milestoneFields.key, key))
				)
				.run();
		}
	}
}
