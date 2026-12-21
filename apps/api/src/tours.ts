import { and, eq, ne } from 'drizzle-orm';
import type { TourListResponse, TourSummary } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { sections, topicFields, topics, tours } from './db/schema';

/** A stored Tour with its internal id, resolved by its case-sensitive alias. */
export type StoredTour = TourSummary & { id: number };

/** Finds one Tour by its exact, case-sensitive alias. */
export function findTourByAlias(db: SusaninDatabase, alias: string): StoredTour | undefined {
	return db
		.select({ id: tours.id, alias: tours.alias, name: tours.name })
		.from(tours)
		.where(eq(tours.alias, alias))
		.get();
}

/** Orders Tours case-insensitively by display name, breaking ties by exact alias. */
export function compareTourSummaries(left: TourSummary, right: TourSummary): number {
	const leftName = left.name.toLowerCase();
	const rightName = right.name.toLowerCase();
	if (leftName < rightName) return -1;
	if (leftName > rightName) return 1;
	if (left.alias < right.alias) return -1;
	if (left.alias > right.alias) return 1;
	return 0;
}

/** A field is authored when it has text and is not marked not applicable. */
export function authoredFieldCondition() {
	return and(eq(topicFields.notApplicable, false), ne(topicFields.text, ''));
}

/**
 * Showable Tours ordered by display name with alias tiebreak. A Tour is Showable
 * while it has at least one Section with a Topic holding an authored, applicable
 * Field; hidden Tours are omitted.
 */
export function loadShowableTourList(db: SusaninDatabase): TourListResponse {
	const rows = db
		.select({ alias: tours.alias, name: tours.name })
		.from(tours)
		.innerJoin(sections, eq(sections.tourId, tours.id))
		.innerJoin(
			topics,
			and(eq(topics.tourId, sections.tourId), eq(topics.sectionNumber, sections.number))
		)
		.innerJoin(topicFields, and(eq(topicFields.topicId, topics.id), authoredFieldCondition()))
		.groupBy(tours.id, tours.alias, tours.name)
		.all();
	rows.sort(compareTourSummaries);
	return { tours: rows };
}

/** True when the Tour currently has at least one authored, applicable Field. */
export function isShowableTour(db: SusaninDatabase, tourId: number): boolean {
	const row = db
		.select({ id: tours.id })
		.from(tours)
		.innerJoin(sections, eq(sections.tourId, tours.id))
		.innerJoin(
			topics,
			and(eq(topics.tourId, sections.tourId), eq(topics.sectionNumber, sections.number))
		)
		.innerJoin(topicFields, and(eq(topicFields.topicId, topics.id), authoredFieldCondition()))
		.where(eq(tours.id, tourId))
		.limit(1)
		.get();
	return row !== undefined;
}

/** Resolves a Tour only while it is Showable; hidden and unknown aliases return undefined. */
export function resolveShowableTour(
	db: SusaninDatabase,
	alias: string
): StoredTour | undefined {
	const tour = findTourByAlias(db, alias);
	if (!tour || !isShowableTour(db, tour.id)) return undefined;
	return tour;
}
