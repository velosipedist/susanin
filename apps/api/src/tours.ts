import { and, eq, ne } from 'drizzle-orm';
import type { TourListResponse, TourSummary } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { milestoneFields, milestones, sections, topics, tours } from './db/schema';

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
	return and(eq(milestoneFields.notApplicable, false), ne(milestoneFields.text, ''));
}

/**
 * The Showable Tours' stored rows: a Tour is Showable while it has at least one
 * Section with a Topic holding a Milestone with an authored, applicable Field.
 */
function selectShowableTours(db: SusaninDatabase) {
	return db
		.select({ id: tours.id, alias: tours.alias, name: tours.name })
		.from(tours)
		.innerJoin(sections, eq(sections.tourId, tours.id))
		.innerJoin(
			topics,
			and(eq(topics.tourId, sections.tourId), eq(topics.sectionNumber, sections.number))
		)
		.innerJoin(milestones, eq(milestones.topicId, topics.id))
		.innerJoin(
			milestoneFields,
			and(eq(milestoneFields.milestoneId, milestones.id), authoredFieldCondition())
		);
}

/** Showable Tours ordered by display name with alias tiebreak; hidden Tours are omitted. */
export function loadShowableTourList(db: SusaninDatabase): TourListResponse {
	const rows = selectShowableTours(db)
		.groupBy(tours.id, tours.alias, tours.name)
		.all()
		.map(({ alias, name }) => ({ alias, name }));
	rows.sort(compareTourSummaries);
	return { tours: rows };
}

/** Resolves a Tour only while it is Showable; hidden and unknown aliases return undefined. */
export function resolveShowableTour(
	db: SusaninDatabase,
	alias: string
): StoredTour | undefined {
	return selectShowableTours(db).where(eq(tours.alias, alias)).limit(1).get();
}
