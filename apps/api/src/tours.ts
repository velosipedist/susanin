import { and, eq, ne, sql } from 'drizzle-orm';
import type { TourListResponse, TourSummary } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { milestoneFields, tours } from './db/schema';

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
 * A Showable Tour has at least one Topic, every Topic has at least one
 * Milestone, and at least one authored, applicable Milestone Field exists.
 * Empty Sections are allowed; a Tour with no Topics or a milestone-less Topic
 * is hidden.
 */
function showableTourCondition() {
	return sql`(
		exists (
			select 1 from topics t
			where t.tour_id = tours.id
		)
		and not exists (
			select 1 from topics t
			where t.tour_id = tours.id
				and not exists (
					select 1 from milestones m
					where m.topic_id = t.id
				)
		)
		and exists (
			select 1 from topics t
			inner join milestones m on m.topic_id = t.id
			inner join milestone_fields f on f.milestone_id = m.id
			where t.tour_id = tours.id
				and f.not_applicable = 0
				and f.text <> ''
		)
	)`;
}

/** The Showable Tours' stored rows, derived on read. */
function selectShowableTours(db: SusaninDatabase) {
	return db.select({ id: tours.id, alias: tours.alias, name: tours.name }).from(tours);
}

/** Showable Tours ordered by display name with alias tiebreak; hidden Tours are omitted. */
export function loadShowableTourList(db: SusaninDatabase): TourListResponse {
	const rows = selectShowableTours(db)
		.where(showableTourCondition())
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
	return selectShowableTours(db)
		.where(and(showableTourCondition(), eq(tours.alias, alias)))
		.limit(1)
		.get();
}
