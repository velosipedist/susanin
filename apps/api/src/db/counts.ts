import { isNotNull, sql } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SusaninDatabase } from './index';
import { accounts, fieldStates } from './schema';

export type AccountCounts = {
	total: number;
	learners: number;
	admins: number;
};

export type FieldStateCounts = {
	total: number;
	learned: number;
	unlearned: number;
};

/** Counts every row in a table. */
export function countRows(db: SusaninDatabase, table: SQLiteTable): number {
	const row = db.select({ count: sql<number>`count(*)` }).from(table).get();
	return row?.count ?? 0;
}

/** Splits every Account into learners and admins. */
export function accountCounts(db: SusaninDatabase): AccountCounts {
	const rows = db
		.select({ isAdmin: accounts.isAdmin, count: sql<number>`count(*)` })
		.from(accounts)
		.groupBy(accounts.isAdmin)
		.all();
	const admins = rows.find((row) => row.isAdmin)?.count ?? 0;
	const total = rows.reduce((sum, row) => sum + row.count, 0);
	return { total, learners: total - admins, admins };
}

/** Counts the Accounts that have chosen a Group. */
export function membershipCount(db: SusaninDatabase): number {
	const row = db
		.select({ count: sql<number>`count(*)` })
		.from(accounts)
		.where(isNotNull(accounts.groupName))
		.get();
	return row?.count ?? 0;
}

/** Splits every Field State by verdict. */
export function fieldStateCounts(db: SusaninDatabase): FieldStateCounts {
	const rows = db
		.select({ value: fieldStates.value, count: sql<number>`count(*)` })
		.from(fieldStates)
		.groupBy(fieldStates.value)
		.all();
	const learned = rows.find((row) => row.value === 'learned')?.count ?? 0;
	const unlearned = rows.find((row) => row.value === 'unlearned')?.count ?? 0;
	return { total: learned + unlearned, learned, unlearned };
}
