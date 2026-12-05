import { eq, notInArray } from 'drizzle-orm';
import type { Group } from '@susanin/shared';
import { contentReport, formatContentReport, type ContentReport } from '../content-report';
import type { SusaninDatabase } from '../db';
import { insertSectionTopics, upsertSection, type ContentWriter } from '../db/content-writer';
import { countRows } from '../db/counts';
import { missingGroups } from '../db/groups';
import { fieldStates, groupSections, sections, topics } from '../db/schema';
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

export type PersistReport = ContentReport & {
	previousFieldStateCount: number;
};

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
			upsertSection(tx, section);
			applyGroup(tx, section);
			insertSectionTopics(tx, section);
		}
	});

	return { ...contentReport(input.content), previousFieldStateCount };
}

function requireGroups(db: SusaninDatabase): void {
	const missing = missingGroups(db);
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

/** Human-readable summary of what one persist wrote and reset. */
export function formatPersistReport(report: PersistReport): string {
	return [
		formatContentReport(report, 'Persisted'),
		`Reset ${report.previousFieldStateCount} Field State(s); Accounts, Group memberships and invite attempts were kept.`
	].join('\n');
}
