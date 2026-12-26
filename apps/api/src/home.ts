import { and, eq } from 'drizzle-orm';
import type { HomeResponse, SectionListResponse, SectionProgress } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { fieldStates, milestoneFields, milestones, sections, topics } from './db/schema';
import { authoredFieldCondition, type StoredTour } from './tours';

type ProgressRow = {
	number: number;
	name: string;
	value: string | null;
};

/** One row per authored, applicable field in one Tour with the account's verdict, if any. */
function loadProgressRows(
	db: SusaninDatabase,
	accountId: number,
	tourId: number
): ProgressRow[] {
	return db
		.select({
			number: sections.number,
			name: sections.name,
			value: fieldStates.value
		})
		.from(sections)
		.innerJoin(
			topics,
			and(eq(topics.tourId, sections.tourId), eq(topics.sectionNumber, sections.number))
		)
		.innerJoin(milestones, eq(milestones.topicId, topics.id))
		.innerJoin(
			milestoneFields,
			and(eq(milestoneFields.milestoneId, milestones.id), authoredFieldCondition())
		)
		.leftJoin(
			fieldStates,
			and(
				eq(fieldStates.accountId, accountId),
				eq(fieldStates.milestoneId, milestones.id),
				eq(fieldStates.fieldKey, milestoneFields.key)
			)
		)
		.where(eq(sections.tourId, tourId))
		.orderBy(sections.number)
		.all();
}

function accumulateProgress(rows: ProgressRow[]): SectionProgress[] {
	const bySection = new Map<number, SectionProgress>();

	for (const row of rows) {
		let progress = bySection.get(row.number);
		if (!progress) {
			progress = {
				number: row.number,
				name: row.name,
				learned: 0,
				unlearned: 0,
				untouched: 0
			};
			bySection.set(row.number, progress);
		}

		if (row.value === 'learned') progress.learned += 1;
		else if (row.value === 'unlearned') progress.unlearned += 1;
		else progress.untouched += 1;
	}

	return sortByNumber([...bySection.values()]);
}

function sortByNumber<T extends { number: number }>(items: readonly T[]): T[] {
	return [...items].sort((left, right) => left.number - right.number);
}

/** One account's payload for a Tour, shared by the Tour home and all-sections routes. */
function loadTourProgress(
	db: SusaninDatabase,
	account: { id: number; displayName: string },
	tour: StoredTour
): HomeResponse {
	const sections = accumulateProgress(loadProgressRows(db, account.id, tour.id));

	return {
		account: { firstName: account.displayName },
		tour: { alias: tour.alias, name: tour.name },
		sections,
		totalSections: sections.length
	};
}

export function loadHome(
	db: SusaninDatabase,
	account: { id: number; displayName: string },
	tour: StoredTour
): HomeResponse {
	return loadTourProgress(db, account, tour);
}

/** Every filled section in route order for one account and Tour. */
export function loadSectionList(
	db: SusaninDatabase,
	account: { id: number; displayName: string },
	tour: StoredTour
): SectionListResponse {
	return loadTourProgress(db, account, tour);
}
