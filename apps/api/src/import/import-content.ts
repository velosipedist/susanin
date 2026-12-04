import { and, eq, sql } from 'drizzle-orm';
import { FIELD_KEYS, GROUPS, type Group } from '@susanin/shared';
import type { SusaninDatabase } from '../db';
import { fieldStates, groupSections, groups, sections, topicFields, topics } from '../db/schema';
import type { ContentFile } from './content';

export class ImportBlockedError extends Error {
	readonly fieldStateCount: number;

	constructor(fieldStateCount: number) {
		super(
			`Refusing to import: ${fieldStateCount} Field State(s) exist. ` +
				'Run again with --reset-progress to wipe every learner verdict first; ' +
				'Accounts and Group memberships are kept.'
		);
		this.name = 'ImportBlockedError';
		this.fieldStateCount = fieldStateCount;
	}
}

export class GroupsMissingError extends Error {
	constructor(missing: readonly Group[]) {
		super(
			`Groups ${missing.join(', ')} are missing. Import never creates Groups; ` +
				'run pnpm db:reset --dev|--prod first.'
		);
		this.name = 'GroupsMissingError';
	}
}

export type ImportReport = {
	sectionCount: number;
	topicCount: number;
	authoredFieldCount: number;
	notApplicableFieldCount: number;
	unwrittenFieldCount: number;
};

export function countFieldStates(db: SusaninDatabase): number {
	const row = db.select({ count: sql<number>`count(*)` }).from(fieldStates).get();
	return row?.count ?? 0;
}

export type ProgressCounts = {
	total: number;
	learned: number;
	unlearned: number;
	accounts: number;
};

/** The exact progress a --reset-progress wipe would destroy, for the prod prompt. */
export function progressCounts(db: SusaninDatabase): ProgressCounts {
	const rows = db
		.select({ value: fieldStates.value, count: sql<number>`count(*)` })
		.from(fieldStates)
		.groupBy(fieldStates.value)
		.all();
	const learned = rows.find((row) => row.value === 'learned')?.count ?? 0;
	const unlearned = rows.find((row) => row.value === 'unlearned')?.count ?? 0;
	const accounts = db
		.select({ count: sql<number>`count(distinct ${fieldStates.accountId})` })
		.from(fieldStates)
		.get();
	return { total: learned + unlearned, learned, unlearned, accounts: accounts?.count ?? 0 };
}

/**
 * Transactionally replaces the content from the single YAML file. The file is
 * the source of truth: Sections are upserted, every Topic is deleted (cascading
 * its six Fields and every verdict) and re-inserted in file order with its Side,
 * all six Field texts and per-field Marked not applicable are written, and the
 * file's Group assignment per Section wins over the stored map. Accounts and
 * Group memberships are never touched. Groups must already exist.
 */
export function importContent(input: {
	db: SusaninDatabase;
	content: ContentFile;
	resetProgress: boolean;
}): ImportReport {
	requireGroups(input.db);

	const existingStates = countFieldStates(input.db);
	if (existingStates > 0 && !input.resetProgress) {
		throw new ImportBlockedError(existingStates);
	}

	input.db.transaction((tx) => {
		if (input.resetProgress) {
			tx.delete(fieldStates).run();
		}

		// Deleting topics cascades to their six fields and to every verdict.
		tx.delete(topics).run();

		for (const section of input.content.sections) {
			tx.insert(sections)
				.values({ number: section.number, name: section.name })
				.onConflictDoUpdate({
					target: sections.number,
					set: { name: section.name }
				})
				.run();

			// The file owns the assignment: replace whatever the stored map holds,
			// clearing it when the file leaves the section unassigned. The unique
			// index on section_number keeps the one-Group-per-Section invariant.
			tx.delete(groupSections).where(eq(groupSections.sectionNumber, section.number)).run();
			if (section.group) {
				tx.insert(groupSections)
					.values({ groupName: section.group, sectionNumber: section.number })
					.run();
			}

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
						.where(and(eq(topicFields.topicId, inserted.id), eq(topicFields.key, key)))
						.run();
				}
			}
		}
	});

	return reportOf(input.content);
}

function requireGroups(db: SusaninDatabase): void {
	const stored = new Set(
		db.select({ name: groups.name }).from(groups).all().map((row) => row.name)
	);
	const missing = GROUPS.filter((group) => !stored.has(group));
	if (missing.length > 0) {
		throw new GroupsMissingError(missing);
	}
}

function reportOf(content: ContentFile): ImportReport {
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

/** Human-readable summary of what one import wrote. */
export function formatImportReport(report: ImportReport): string {
	return [
		`Imported ${report.sectionCount} sections and ${report.topicCount} topics.`,
		`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} marked not applicable, ${report.unwrittenFieldCount} unwritten.`
	].join('\n');
}
