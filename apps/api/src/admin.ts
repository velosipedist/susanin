import { eq, sql } from 'drizzle-orm';
import type {
	AdminDashboardResponse,
	AdminPeopleResponse,
	AdminSectionStatus
} from '@susanin/shared';
import type { ApiConfig } from './config';
import type { SusaninDatabase } from './db';
import { accounts, fieldStates, sections, topicFields, topics } from './db/schema';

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

export function loadDashboard(db: SusaninDatabase): AdminDashboardResponse {
	const rows = db
		.select({
			number: sections.number,
			name: sections.name,
			topicCount: sql<number>`count(distinct ${topics.id})`,
			authoredFields: sql<number>`coalesce(sum(case when ${topicFields.notApplicable} = 0 and ${topicFields.text} <> '' then 1 else 0 end), 0)`,
			notApplicableFields: sql<number>`coalesce(sum(case when ${topicFields.notApplicable} = 1 then 1 else 0 end), 0)`,
			emptyFields: sql<number>`coalesce(sum(case when ${topicFields.notApplicable} = 0 and ${topicFields.text} = '' then 1 else 0 end), 0)`
		})
		.from(sections)
		.leftJoin(topics, eq(topics.sectionNumber, sections.number))
		.leftJoin(topicFields, eq(topicFields.topicId, topics.id))
		.groupBy(sections.number, sections.name)
		.orderBy(sections.number)
		.all();

	const summaries = rows.map((row) => ({ ...row, status: sectionStatus(row) }));

	return {
		sections: summaries,
		totalSections: summaries.length
	};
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
 * as touched when the account has at least one field state in it.
 */
export function loadPeople(db: SusaninDatabase, config: ApiConfig): AdminPeopleResponse {
	const rows = db
		.select({
			telegramId: accounts.telegramId,
			displayName: accounts.displayName,
			isAdmin: accounts.isAdmin,
			touchedSections: sql<number>`count(distinct ${topics.sectionNumber})`
		})
		.from(accounts)
		.leftJoin(fieldStates, eq(fieldStates.accountId, accounts.id))
		.leftJoin(topics, eq(topics.id, fieldStates.topicId))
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
