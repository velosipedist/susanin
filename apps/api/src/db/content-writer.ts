import { and, eq } from 'drizzle-orm';
import { FIELD_KEYS } from '@susanin/shared';
import type { ContentMilestone, ContentSection, ContentTopic } from '../content';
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
 * Inserts one Section's Topics in array order, each with its ordered Milestones.
 * The milestone insert trigger supplies the six Fields, which are then written
 * with each Milestone's Content text and not-applicable flags.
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

		insertTopicMilestones(tx, insertedTopic.id, topic);
	}
}

/** Inserts one Topic's Milestones in array order and writes each one's Fields. */
function insertTopicMilestones(tx: ContentWriter, topicId: number, topic: ContentTopic): void {
	for (const [index, milestone] of topic.milestones.entries()) {
		const insertedMilestone = tx
			.insert(milestones)
			.values({
				topicId,
				position: index + 1,
				name: milestone.name
			})
			.returning({ id: milestones.id })
			.get();

		if (!insertedMilestone) {
			throw new Error(`Could not insert Milestone ${milestone.name} for Topic ${topic.name}.`);
		}

		writeMilestoneFields(tx, insertedMilestone.id, milestone);
	}
}

/** Writes the six Field answers onto the rows the milestone insert trigger created. */
function writeMilestoneFields(
	tx: ContentWriter,
	milestoneId: number,
	milestone: ContentMilestone
): void {
	for (const key of FIELD_KEYS) {
		const field = milestone.fields[key];
		tx.update(milestoneFields)
			.set({ text: field.text, notApplicable: field.notApplicable })
			.where(
				and(eq(milestoneFields.milestoneId, milestoneId), eq(milestoneFields.key, key))
			)
			.run();
	}
}
