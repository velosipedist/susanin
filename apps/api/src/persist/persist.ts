import { and, eq, notInArray } from 'drizzle-orm';
import { FIELD_KEYS, GROUPS, type Group } from '@susanin/shared';
import type { SusaninDatabase } from '../db';
import { countRows } from '../db/counts';
import {
	fieldStates,
	groupSections,
	groups,
	sections,
	topicFields,
	topics
} from '../db/schema';
import type { ContentFile, ContentSection } from '../import/content';

export class PersistGroupsMissingError extends Error {
	constructor(missing: readonly Group[]) {
		super(
			`Groups ${missing.join(', ')} are missing. Structure is provisioned separately; ` +
				'run pnpm db:init --dev|--prod first.'
		);
		this.name = 'PersistGroupsMissingError';
	}
}

export type PersistReport = {
	sectionCount: number;
	topicCount: number;
	authoredFieldCount: number;
	notApplicableFieldCount: number;
	unwrittenFieldCount: number;
	previousFieldStateCount: number;
};

/** Any insert/delete surface shared by a database and its transaction. */
type ContentWriter = Pick<SusaninDatabase, 'delete' | 'insert'>;

/**
 * Replaces the database's Tour content with the Content file in one
 * transaction. Every Field State is reset; Sections absent from the file are
 * deleted with their Topics, assignments and verdicts; the file's Sections are
 * upserted and their Topics, Fields and Sides replaced. An absent `group` key
 * preserves the stored assignment, an explicit null clears it and a present
 * Group replaces it. Accounts, Group memberships and invite attempts are never
 * touched. Groups A–E must already exist, and no model or network is used.
 */
export function persistContent(input: {
	db: SusaninDatabase;
	content: ContentFile;
}): PersistReport {
	requireGroups(input.db);
	const previousFieldStateCount = countRows(input.db, fieldStates);

	input.db.transaction((tx) => {
		tx.delete(fieldStates).run();

		const fileNumbers = input.content.sections.map((section) => section.number);
		if (fileNumbers.length === 0) {
			tx.delete(sections).run();
		} else {
			tx.delete(sections).where(notInArray(sections.number, fileNumbers)).run();
		}

		// Every remaining Section comes from the file, so its Topic set is
		// rebuilt from scratch. Deleting Topics cascades their six Fields and
		// any verdicts; the Field States were already cleared above.
		tx.delete(topics).run();

		for (const section of input.content.sections) {
			tx.insert(sections)
				.values({ number: section.number, name: section.name })
				.onConflictDoUpdate({
					target: sections.number,
					set: { name: section.name }
				})
				.run();

			applyGroup(tx, section);

			for (const [index, topic] of section.topics.entries()) {
				const inserted = tx
					.insert(topics)
					.values({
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
						.where(
							and(eq(topicFields.topicId, inserted.id), eq(topicFields.key, key))
						)
						.run();
				}
			}
		}
	});

	return { ...reportOf(input.content), previousFieldStateCount };
}

function requireGroups(db: SusaninDatabase): void {
	const stored = new Set(
		db.select({ name: groups.name }).from(groups).all().map((row) => row.name)
	);
	const missing = GROUPS.filter((group) => !stored.has(group));
	if (missing.length > 0) {
		throw new PersistGroupsMissingError(missing);
	}
}

/** Applies the file's Group value: absent preserves, null clears, present replaces. */
function applyGroup(tx: ContentWriter, section: ContentSection): void {
	if (section.group === undefined) return;

	tx.delete(groupSections).where(eq(groupSections.sectionNumber, section.number)).run();
	if (section.group !== null) {
		tx.insert(groupSections)
			.values({ groupName: section.group, sectionNumber: section.number })
			.run();
	}
}

function reportOf(content: ContentFile): Omit<PersistReport, 'previousFieldStateCount'> {
	let topicCount = 0;
	let authoredFieldCount = 0;
	let notApplicableFieldCount = 0;
	let unwrittenFieldCount = 0;

	for (const section of content.sections) {
		for (const topic of section.topics) {
			topicCount += 1;
			for (const key of FIELD_KEYS) {
				const field = topic.fields[key];
				if (field.notApplicable) notApplicableFieldCount += 1;
				else if (field.text.trim() !== '') authoredFieldCount += 1;
				else unwrittenFieldCount += 1;
			}
		}
	}

	return {
		sectionCount: content.sections.length,
		topicCount,
		authoredFieldCount,
		notApplicableFieldCount,
		unwrittenFieldCount
	};
}

/** Human-readable summary of what one persist wrote and reset. */
export function formatPersistReport(report: PersistReport): string {
	return [
		`Persisted ${report.sectionCount} sections and ${report.topicCount} topics.`,
		`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} marked not applicable, ${report.unwrittenFieldCount} unwritten.`,
		`Reset ${report.previousFieldStateCount} Field State(s); Accounts, Group memberships and invite attempts were kept.`
	].join('\n');
}
