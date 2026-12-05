import { eq, sql } from 'drizzle-orm';
import type { Group } from '@susanin/shared';
import { contentReport, type ContentReport } from '../content-report';
import type { SusaninDatabase } from '../db';
import { insertSectionTopics, upsertSection } from '../db/content-writer';
import { countRows, fieldStateCounts } from '../db/counts';
import { missingGroups } from '../db/groups';
import { fieldStates, groupSections, topics } from '../db/schema';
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

export type ProgressCounts = {
	total: number;
	learned: number;
	unlearned: number;
	accounts: number;
};

/** The exact progress a --reset-progress wipe would destroy, for the prod prompt. */
export function progressCounts(db: SusaninDatabase): ProgressCounts {
	const counts = fieldStateCounts(db);
	const accounts = db
		.select({ count: sql<number>`count(distinct ${fieldStates.accountId})` })
		.from(fieldStates)
		.get();
	return { ...counts, accounts: accounts?.count ?? 0 };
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
}): ContentReport {
	requireGroups(input.db);

	const existingStates = countRows(input.db, fieldStates);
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
			upsertSection(tx, section);

			// The file owns the assignment: replace whatever the stored map holds,
			// clearing it when the file leaves the section unassigned. The unique
			// index on section_number keeps the one-Group-per-Section invariant.
			tx.delete(groupSections).where(eq(groupSections.sectionNumber, section.number)).run();
			if (section.group) {
				tx.insert(groupSections)
					.values({ groupName: section.group, sectionNumber: section.number })
					.run();
			}

			insertSectionTopics(tx, section);
		}
	});

	return contentReport(input.content);
}

function requireGroups(db: SusaninDatabase): void {
	const missing = missingGroups(db);
	if (missing.length > 0) {
		throw new GroupsMissingError(missing);
	}
}
