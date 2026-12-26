import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { contentReport, formatContentReport, type ContentReport } from '../content-report';
import type { SusaninDatabase } from '../db';
import { insertSectionTopics, upsertSection } from '../db/content-writer';
import type { FieldStateCounts } from '../db/counts';
import {
	fieldStates,
	milestoneFields,
	milestones,
	sections,
	topics,
	tours
} from '../db/schema';
import type { ContentFile } from '../content';

export type PersistReport = ContentReport & {
	tourAlias: string;
	tourName: string;
	previousFieldStateCount: number;
};

/** Data the persist workflow never touches, named in both summaries. */
const KEPT_DATA = 'Accounts, invite attempts, other Tours, Quizzes and quiz progress';

/** The read and write surface shared by a database handle and its transaction. */
type PersistDatabase = Pick<SusaninDatabase, 'select' | 'delete' | 'insert' | 'update'>;

/** The stored progress and content rows a persist destroys or replaces for one Tour. */
export type PersistCounts = {
	fieldStates: FieldStateCounts;
	sections: number;
	absentSections: number;
	topics: number;
	milestones: number;
	fields: number;
};

/** Finds the Tour a Content file targets without creating it. */
function findTourId(db: PersistDatabase, alias: string): number | undefined {
	return db.select({ id: tours.id }).from(tours).where(eq(tours.alias, alias)).get()?.id;
}

/** Whether an installed Tour carries the Admin-touched flag; a missing Tour is unflagged. */
export function isTourAdminTouched(db: SusaninDatabase, alias: string): boolean {
	const stored = db
		.select({ adminTouched: tours.adminTouched })
		.from(tours)
		.where(eq(tours.alias, alias))
		.get();
	return stored?.adminTouched ?? false;
}

/**
 * Creates a Tour or renames the existing one with the same alias, clearing its
 * Admin-touched flag; returns its id.
 */
function upsertTour(tx: PersistDatabase, content: ContentFile): number {
	const existing = tx
		.select({ id: tours.id })
		.from(tours)
		.where(eq(tours.alias, content.tour_alias))
		.get();
	if (existing) {
		tx.update(tours)
			.set({ name: content.name, adminTouched: false })
			.where(eq(tours.id, existing.id))
			.run();
		return existing.id;
	}
	const inserted = tx
		.insert(tours)
		.values({ alias: content.tour_alias, name: content.name, adminTouched: false })
		.returning({ id: tours.id })
		.get();
	if (!inserted) {
		throw new Error(`Could not create Tour ${content.tour_alias}.`);
	}
	return inserted.id;
}

/** Splits the target Tour's Field States by verdict. */
function tourFieldStateCounts(db: PersistDatabase, tourId: number): FieldStateCounts {
	const rows = db
		.select({ value: fieldStates.value, count: sql<number>`count(*)` })
		.from(fieldStates)
		.innerJoin(milestones, eq(milestones.id, fieldStates.milestoneId))
		.innerJoin(topics, eq(topics.id, milestones.topicId))
		.where(eq(topics.tourId, tourId))
		.groupBy(fieldStates.value)
		.all();
	const learned = rows.find((row) => row.value === 'learned')?.count ?? 0;
	const unlearned = rows.find((row) => row.value === 'unlearned')?.count ?? 0;
	return { total: learned + unlearned, learned, unlearned };
}

/** Reads the exact stored counts for the named Tour and compares the file's Sections to them. */
export function persistCounts(db: SusaninDatabase, content: ContentFile): PersistCounts {
	const tourId = findTourId(db, content.tour_alias);
	if (tourId === undefined) {
		return {
			fieldStates: { total: 0, learned: 0, unlearned: 0 },
			sections: 0,
			absentSections: 0,
			topics: 0,
			milestones: 0,
			fields: 0
		};
	}

	const storedSectionNumbers = db
		.select({ number: sections.number })
		.from(sections)
		.where(eq(sections.tourId, tourId))
		.all()
		.map((row) => row.number);
	const fileNumbers = new Set(content.sections.map((section) => section.number));
	const topicCount = db
		.select({ count: sql<number>`count(*)` })
		.from(topics)
		.where(eq(topics.tourId, tourId))
		.get()?.count;
	const milestoneCount = db
		.select({ count: sql<number>`count(*)` })
		.from(milestones)
		.innerJoin(topics, eq(topics.id, milestones.topicId))
		.where(eq(topics.tourId, tourId))
		.get()?.count;
	const fieldCount = db
		.select({ count: sql<number>`count(*)` })
		.from(milestoneFields)
		.innerJoin(milestones, eq(milestones.id, milestoneFields.milestoneId))
		.innerJoin(topics, eq(topics.id, milestones.topicId))
		.where(eq(topics.tourId, tourId))
		.get()?.count;

	return {
		fieldStates: tourFieldStateCounts(db, tourId),
		sections: storedSectionNumbers.length,
		absentSections: storedSectionNumbers.filter((number) => !fileNumbers.has(number)).length,
		topics: topicCount ?? 0,
		milestones: milestoneCount ?? 0,
		fields: fieldCount ?? 0
	};
}

/** The destruction summary shown before the typed prod confirmation. */
export function formatPersistSummary(counts: PersistCounts, content: ContentFile): string {
	const file = contentReport(content);
	return [
		`tour:persist will replace Tour "${content.name}" (${content.tour_alias}) in the prod database and reset that Tour's learner progress:`,
		`  Field States to destroy: ${counts.fieldStates.total} (${counts.fieldStates.learned} learned, ${counts.fieldStates.unlearned} unlearned)`,
		`  Sections stored: ${counts.sections}; ${counts.absentSections} absent from the Content file and deleted`,
		`  Topics stored and replaced: ${counts.topics}`,
		`  Milestones stored and replaced: ${counts.milestones}`,
		`  Fields stored and replaced: ${counts.fields}`,
		`  Content file: Sections ${file.sectionCount}, Topics ${file.topicCount}, Milestones ${file.milestoneCount}; Fields: ${file.authoredFieldCount} authored, ${file.notApplicableFieldCount} not applicable, ${file.unwrittenFieldCount} unwritten`,
		`  ${KEPT_DATA} are kept.`
	].join('\n');
}

/**
 * Replaces the named Tour's content with the Content file in one transaction.
 * The Tour is upserted by its case-sensitive alias: a changed display name
 * updates the same Tour, while a new alias creates a new Tour and leaves the
 * old one intact. Every Field State belonging to this Tour's Milestones is
 * reset; Sections of this Tour absent from the file are deleted with their
 * Topics, Milestones and verdicts; the file's Sections are upserted and their
 * Topics, Milestones, Fields and Sides replaced. The Tour's `admin_touched`
 * flag clears in the same transaction as the content write. Other Tours,
 * Accounts, invite attempts, Quizzes and quiz progress are never touched, and
 * no model or network is used.
 */
export function persistContent(input: {
	db: SusaninDatabase;
	content: ContentFile;
}): PersistReport {
	const { db, content } = input;

	const previousFieldStateCount = db.transaction((tx) => {
		const tourId = upsertTour(tx, content);
		const stateCount = tourFieldStateCounts(tx, tourId).total;

		tx.delete(fieldStates)
			.where(
				inArray(
					fieldStates.milestoneId,
					tx
						.select({ id: milestones.id })
						.from(milestones)
						.innerJoin(topics, eq(topics.id, milestones.topicId))
						.where(eq(topics.tourId, tourId))
				)
			)
			.run();

		// Every retained Section of this Tour comes from the file, so its Topic
		// set is rebuilt from scratch. Deleting Topics cascades their Milestones,
		// six Fields and any remaining verdicts; other Tours are untouched.
		tx.delete(topics).where(eq(topics.tourId, tourId)).run();

		const fileNumbers = content.sections.map((section) => section.number);
		if (fileNumbers.length === 0) {
			tx.delete(sections).where(eq(sections.tourId, tourId)).run();
		} else {
			tx.delete(sections)
				.where(and(eq(sections.tourId, tourId), notInArray(sections.number, fileNumbers)))
				.run();
		}

		for (const section of content.sections) {
			upsertSection(tx, tourId, section);
			insertSectionTopics(tx, tourId, section);
		}

		return stateCount;
	});

	return {
		...contentReport(content),
		tourAlias: content.tour_alias,
		tourName: content.name,
		previousFieldStateCount
	};
}

/** Human-readable summary of what one persist wrote and reset. */
export function formatPersistReport(report: PersistReport): string {
	return [
		`Tour "${report.tourName}" (${report.tourAlias})`,
		formatContentReport(report),
		`Reset ${report.previousFieldStateCount} Field State(s); ${KEPT_DATA} were kept.`
	].join('\n');
}
