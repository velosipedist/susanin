import { and, eq, sql, type SQL } from 'drizzle-orm';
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

/**
 * SQLite's single-argument trim removes only spaces, while JavaScript trim
 * (used by Content reports and learner cards) strips every ECMAScript
 * whitespace code point. Name them explicitly so both sides agree.
 */
const ECMASCRIPT_WHITESPACE_SQL = sql.raw(
	'char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)'
);

function trimmedFieldText() {
	return sql`trim(${milestoneFields.text}, ${ECMASCRIPT_WHITESPACE_SQL})`;
}

/** A field is authored when it has non-whitespace text and is not marked not applicable. */
export function authoredFieldCondition(): SQL {
	return sql`(${eq(milestoneFields.notApplicable, false)} and ${trimmedFieldText()} <> '')`;
}

/** A field is empty when it is applicable and its text contains only whitespace. */
export function emptyFieldCondition(): SQL {
	return sql`(${eq(milestoneFields.notApplicable, false)} and ${trimmedFieldText()} = '')`;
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
