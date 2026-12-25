import { and, eq, sql } from 'drizzle-orm';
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

/** A field is authored when it has non-whitespace text and is not marked not applicable. */
export function authoredFieldCondition() {
	return and(
		eq(milestoneFields.notApplicable, false),
		sql`trim(${milestoneFields.text}) <> ''`
	);
}

/**
 * A Showable Tour has at least one authored, applicable Milestone Field and
 * every Topic has at least one Milestone. The authored Field implies at least
 * one Topic; empty Sections are allowed, while a milestone-less Topic hides
 * the Tour.
 */
function showableTourCondition() {
	return sql`(
		not exists (
			select 1 from topics
			where topics.tour_id = tours.id
				and not exists (
					select 1 from milestones
					where milestones.topic_id = topics.id
				)
		)
		and exists (
			select 1 from topics
			inner join milestones on milestones.topic_id = topics.id
			inner join milestone_fields on milestone_fields.milestone_id = milestones.id
			where topics.tour_id = tours.id
				and ${authoredFieldCondition()}
		)
	)`;
}

/** Showable Tour rows derived on read, optionally narrowed to one exact alias. */
function selectShowableTours(db: SusaninDatabase, alias?: string) {
	const condition =
		alias === undefined
			? showableTourCondition()
			: and(showableTourCondition(), eq(tours.alias, alias));

	return db
		.select({ id: tours.id, alias: tours.alias, name: tours.name })
		.from(tours)
		.where(condition);
}

/** Showable Tours ordered by display name with alias tiebreak; hidden Tours are omitted. */
export function loadShowableTourList(db: SusaninDatabase): TourListResponse {
	const rows = selectShowableTours(db)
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
	return selectShowableTours(db, alias).limit(1).get();
}
