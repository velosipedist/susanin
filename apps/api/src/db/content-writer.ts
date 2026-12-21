import { and, eq } from 'drizzle-orm';
import { FIELD_KEYS } from '@susanin/shared';
import type { ContentSection } from '../content';
import type { SusaninDatabase } from './index';
import { sections, topicFields, topics } from './schema';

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
 * Inserts one Section's Topics in array order. The six-row trigger supplies each
 * Topic's Fields, which are then written with its text and not-applicable flag.
 */
export function insertSectionTopics(
	tx: ContentWriter,
	tourId: number,
	section: ContentSection
): void {
	for (const [index, topic] of section.topics.entries()) {
		const inserted = tx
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

		if (!inserted) {
			throw new Error(`Could not insert section ${section.number}: ${topic.name}.`);
		}

		for (const key of FIELD_KEYS) {
			const field = topic.fields[key];
			tx.update(topicFields)
				.set({ text: field.text, notApplicable: field.notApplicable })
				.where(and(eq(topicFields.topicId, inserted.id), eq(topicFields.key, key)))
				.run();
		}
	}
}
