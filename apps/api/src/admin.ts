import { and, eq, sql, type SQL } from 'drizzle-orm';
import type {
	AdminPeopleResponse,
	AdminSectionStatus,
	AdminTourDetailResponse,
	AdminTourListResponse
} from '@susanin/shared';
import type { ApiConfig } from './config';
import type { SusaninDatabase } from './db';
import {
	accounts,
	fieldStates,
	milestoneFields,
	milestones,
	sections,
	topics,
	tours
} from './db/schema';
import {
	authoredFieldCondition,
	compareTourSummaries,
	emptyFieldCondition,
	type StoredTour
} from './tours';

/**
 * Admin rights are granted by `ADMIN_IDS` or by the stored in-app flag. Both
 * are checked on every request so a hidden screen is never the control.
 */
export function isAdminAccount(
	account: { telegramId: number; isAdmin: boolean },
	config: ApiConfig
): boolean {
	return account.isAdmin || config.adminIds.includes(account.telegramId);
}

/** Every installed Tour, including hidden ones, in directory order. */
export function loadTourList(db: SusaninDatabase): AdminTourListResponse {
	const rows = db
		.select({ alias: tours.alias, name: tours.name, adminTouched: tours.adminTouched })
		.from(tours)
		.all();
	rows.sort(compareTourSummaries);
	return { tours: rows };
}

/** One Tour's Section summaries with field counts and status. */
export function loadTourDetail(
	db: SusaninDatabase,
	tour: StoredTour
): AdminTourDetailResponse {
	const rows = db
		.select({
			number: sections.number,
			name: sections.name,
			topicCount: sql<number>`count(distinct ${topics.id})`,
			authoredFields: fieldCount(authoredFieldCondition()),
			notApplicableFields: fieldCount(eq(milestoneFields.notApplicable, true)),
			emptyFields: fieldCount(emptyFieldCondition())
		})
		.from(sections)
		.leftJoin(
			topics,
			and(eq(topics.tourId, sections.tourId), eq(topics.sectionNumber, sections.number))
		)
		.leftJoin(milestones, eq(milestones.topicId, topics.id))
		.leftJoin(milestoneFields, eq(milestoneFields.milestoneId, milestones.id))
		.where(eq(sections.tourId, tour.id))
		.groupBy(sections.tourId, sections.number, sections.name)
		.orderBy(sections.number)
		.all();

	const summaries = rows.map((row) => ({ ...row, status: sectionStatus(row) }));

	return {
		tour: { alias: tour.alias, name: tour.name },
		sections: summaries,
		totalSections: summaries.length
	};
}

/** Counts joined Milestone Field rows that satisfy one SQL condition. */
function fieldCount(condition: SQL): SQL<number> {
	return sql<number>`coalesce(sum(case when ${condition} then 1 else 0 end), 0)`;
}

function sectionStatus(row: {
	authoredFields: number;
	emptyFields: number;
}): AdminSectionStatus {
	if (row.authoredFields === 0) return 'empty';
	if (row.emptyFields === 0) return 'complete';
	return 'partial';
}

/**
 * Every account with the number of sections it has touched. A section counts
 * as touched when the account has at least one field state in it; Section
 * numbers are only unique within a Tour, so the Tour id is part of the count.
 */
export function loadPeople(db: SusaninDatabase, config: ApiConfig): AdminPeopleResponse {
	const rows = db
		.select({
			telegramId: accounts.telegramId,
			displayName: accounts.displayName,
			isAdmin: accounts.isAdmin,
			touchedSections: sql<number>`count(distinct ${topics.tourId} || ':' || ${topics.sectionNumber})`
		})
		.from(accounts)
		.leftJoin(fieldStates, eq(fieldStates.accountId, accounts.id))
		.leftJoin(milestones, eq(milestones.id, fieldStates.milestoneId))
		.leftJoin(topics, eq(topics.id, milestones.topicId))
		.groupBy(accounts.id)
		.orderBy(accounts.displayName, accounts.telegramId)
		.all();

	return {
		people: rows.map((row) => ({
			telegramId: row.telegramId,
			displayName: row.displayName,
			touchedSections: row.touchedSections,
			isAdmin: isAdminAccount(row, config)
		}))
	};
}

/**
 * Grants or revokes the stored admin flag. `ADMIN_IDS` is checked separately on
 * every request, so revoking here cannot remove an environment grant.
 */
export function setAccountAdmin(
	db: SusaninDatabase,
	input: { telegramId: number; isAdmin: boolean }
): boolean {
	const result = db
		.update(accounts)
		.set({ isAdmin: input.isAdmin })
		.where(eq(accounts.telegramId, input.telegramId))
		.run();
	return result.changes > 0;
}
