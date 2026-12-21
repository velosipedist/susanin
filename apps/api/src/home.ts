import { and, eq, ne, sql } from 'drizzle-orm';
import type { HomeResponse, SectionListResponse, SectionProgress } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { fieldStates, sections, topicFields, topics } from './db/schema';

type ProgressRow = {
	number: number;
	name: string;
	value: string | null;
};

/** A field is learnable when it has authored text and is not marked not applicable. */
function authoredFieldCondition() {
	return and(eq(topicFields.notApplicable, false), ne(topicFields.text, ''));
}

/** One row per authored, applicable field with the account's verdict, if any. */
function loadProgressRows(db: SusaninDatabase, accountId: number): ProgressRow[] {
	return db
		.select({
			number: sections.number,
			name: sections.name,
			value: fieldStates.value
		})
		.from(sections)
		.innerJoin(topics, eq(topics.sectionNumber, sections.number))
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

/** How many sections have at least one authored, applicable field. */
function countFilledSections(db: SusaninDatabase): number {
	const row = db
		.select({ count: sql<number>`count(distinct ${sections.number})` })
		.from(sections)
		.innerJoin(topics, eq(topics.sectionNumber, sections.number))
		.innerJoin(
			topicFields,
			and(eq(topicFields.topicId, topics.id), authoredFieldCondition())
		)
		.get();

	return row?.count ?? 0;
}

/** One account's payload shared by the home and all-sections routes. */
function loadAccountProgress(
	db: SusaninDatabase,
	account: { id: number; displayName: string }
): HomeResponse {
	return {
		account: { firstName: account.displayName },
		sections: accumulateProgress(loadProgressRows(db, account.id)),
		totalSections: countFilledSections(db)
	};
}

export function loadHome(
	db: SusaninDatabase,
	account: { id: number; displayName: string }
): HomeResponse {
	return loadAccountProgress(db, account);
}

/** Every filled section in route order for one account. */
export function loadSectionList(
	db: SusaninDatabase,
	account: { id: number; displayName: string }
): SectionListResponse {
	return loadAccountProgress(db, account);
}
