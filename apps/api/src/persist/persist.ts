import { notInArray } from 'drizzle-orm';
import { contentReport, formatContentReport, type ContentReport } from '../content-report';
import type { SusaninDatabase } from '../db';
import { insertSectionTopics, upsertSection } from '../db/content-writer';
import { countRows, fieldStateCounts, type FieldStateCounts } from '../db/counts';
import { fieldStates, sections, topicFields, topics } from '../db/schema';
import type { ContentFile } from '../content';

export type PersistReport = ContentReport & {
	previousFieldStateCount: number;
};

/** The stored progress and content rows a persist destroys or replaces. */
export type PersistCounts = {
	fieldStates: FieldStateCounts;
	sections: number;
	absentSections: number;
	topics: number;
	fields: number;
};

/** Reads the exact stored counts and compares the file's Sections to them. */
export function persistCounts(db: SusaninDatabase, content: ContentFile): PersistCounts {
	const storedSectionNumbers = db
		.select({ number: sections.number })
		.from(sections)
		.all()
		.map((row) => row.number);
	const fileNumbers = new Set(content.sections.map((section) => section.number));

	return {
		fieldStates: fieldStateCounts(db),
		sections: storedSectionNumbers.length,
		absentSections: storedSectionNumbers.filter((number) => !fileNumbers.has(number)).length,
		topics: countRows(db, topics),
		fields: countRows(db, topicFields)
	};
}

/** The destruction summary shown before the typed prod confirmation. */
export function formatPersistSummary(counts: PersistCounts, content: ContentFile): string {
	const file = contentReport(content);
	return [
		"tour:persist will replace the prod Tour's content and reset learner progress:",
		`  Field States to destroy: ${counts.fieldStates.total} (${counts.fieldStates.learned} learned, ${counts.fieldStates.unlearned} unlearned)`,
		`  Sections stored: ${counts.sections}; ${counts.absentSections} absent from the Content file and deleted`,
		`  Topics stored and replaced: ${counts.topics}`,
		`  Fields stored and replaced: ${counts.fields}`,
		`  Content file: Sections ${file.sectionCount}, Topics ${file.topicCount}; Fields: ${file.authoredFieldCount} authored, ${file.notApplicableFieldCount} not applicable, ${file.unwrittenFieldCount} unwritten`,
		'  Accounts and invite attempts are kept.'
	].join('\n');
}

/**
 * Replaces the database's Tour content with the Content file in one
 * transaction. Every Field State is reset; Sections absent from the file are
 * deleted with their Topics and verdicts; the file's Sections are upserted and
 * their Topics, Fields and Sides replaced. Accounts, invite attempts, Quizzes
 * and quiz progress are never touched, and no model or network is used.
 */
export function persistContent(input: {
	db: SusaninDatabase;
	content: ContentFile;
}): PersistReport {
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
			upsertSection(tx, section);
			insertSectionTopics(tx, section);
		}
	});

	return { ...contentReport(input.content), previousFieldStateCount };
}

/** Human-readable summary of what one persist wrote and reset. */
export function formatPersistReport(report: PersistReport): string {
	return [
		formatContentReport(report, 'Persisted'),
		`Reset ${report.previousFieldStateCount} Field State(s); Accounts and invite attempts were kept.`
	].join('\n');
}
