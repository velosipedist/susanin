import { and, eq, sql } from 'drizzle-orm';
import type { HomeResponse, SectionListResponse, SectionProgress } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { fieldStates, sections, topicFields, topics } from './db/schema';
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
		.innerJoin(
			topicFields,
			and(eq(topicFields.topicId, topics.id), authoredFieldCondition())
		)
		.leftJoin(
			fieldStates,
			and(
				eq(fieldStates.accountId, accountId),
				eq(fieldStates.topicId, topics.id),
				eq(fieldStates.fieldKey, topicFields.key)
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

/** How many sections of one Tour have at least one authored, applicable field. */
function countFilledSections(db: SusaninDatabase, tourId: number): number {
	const row = db
		.select({ count: sql<number>`count(distinct ${sections.number})` })
		.from(sections)
		.innerJoin(
			topics,
			and(eq(topics.tourId, sections.tourId), eq(topics.sectionNumber, sections.number))
		)
		.innerJoin(
			topicFields,
			and(eq(topicFields.topicId, topics.id), authoredFieldCondition())
		)
		.where(eq(sections.tourId, tourId))
		.get();

	return row?.count ?? 0;
}

/** One account's payload for a Tour, shared by the Tour home and all-sections routes. */
function loadTourProgress(
	db: SusaninDatabase,
	account: { id: number; displayName: string },
	tour: StoredTour
): HomeResponse {
	return {
		account: { firstName: account.displayName },
		tour: { alias: tour.alias, name: tour.name },
		sections: accumulateProgress(loadProgressRows(db, account.id, tour.id)),
		totalSections: countFilledSections(db, tour.id)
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
