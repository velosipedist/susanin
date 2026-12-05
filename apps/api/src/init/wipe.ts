import { isNotNull, sql } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SusaninDatabase } from '../db';
import { applyMigrations } from '../db';
import {
	accounts,
	fieldStates,
	groupSections,
	groups,
	inviteAttempts,
	sections,
	topicFields,
	topics
} from '../db/schema';

/** Everything an explicit wipe destroys, for the prod confirmation prompt. */
export type WipeCounts = {
	accounts: { total: number; learners: number; admins: number };
	memberships: number;
	fieldStates: { total: number; learned: number; unlearned: number };
	inviteAttempts: number;
	groups: number;
	sections: number;
	topics: number;
	fields: number;
	assignments: number;
};

function countOf(db: SusaninDatabase, table: SQLiteTable): number {
	const row = db.select({ count: sql<number>`count(*)` }).from(table).get();
	return row?.count ?? 0;
}

/** The exact rows a wipe would destroy, read before anything is touched. */
export function wipeCounts(db: SusaninDatabase): WipeCounts {
	const accountRows = db
		.select({ isAdmin: accounts.isAdmin, count: sql<number>`count(*)` })
		.from(accounts)
		.groupBy(accounts.isAdmin)
		.all();
	const admins = accountRows.find((row) => row.isAdmin)?.count ?? 0;
	const totalAccounts = accountRows.reduce((sum, row) => sum + row.count, 0);
	const memberships = db
		.select({ count: sql<number>`count(*)` })
		.from(accounts)
		.where(isNotNull(accounts.groupName))
		.get();
	const progressRows = db
		.select({ value: fieldStates.value, count: sql<number>`count(*)` })
		.from(fieldStates)
		.groupBy(fieldStates.value)
		.all();
	const learned = progressRows.find((row) => row.value === 'learned')?.count ?? 0;
	const unlearned = progressRows.find((row) => row.value === 'unlearned')?.count ?? 0;

	return {
		accounts: { total: totalAccounts, learners: totalAccounts - admins, admins },
		memberships: memberships?.count ?? 0,
		fieldStates: { total: learned + unlearned, learned, unlearned },
		inviteAttempts: countOf(db, inviteAttempts),
		groups: countOf(db, groups),
		sections: countOf(db, sections),
		topics: countOf(db, topics),
		fields: countOf(db, topicFields),
		assignments: countOf(db, groupSections)
	};
}

/** The destruction summary shown before the typed prod confirmation. */
export function formatWipeSummary(counts: WipeCounts): string {
	const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
	return [
		'db:init --wipe will destroy every row in the prod database and recreate the schema from migrations:',
		`  Accounts: ${counts.accounts.total} (${plural(counts.accounts.learners, 'learner')}, ${plural(counts.accounts.admins, 'admin')})`,
		`  Group memberships: ${counts.memberships}`,
		`  Field States: ${counts.fieldStates.total} (${counts.fieldStates.learned} learned, ${counts.fieldStates.unlearned} unlearned)`,
		`  Invite attempts: ${counts.inviteAttempts}`,
		`  Groups: ${counts.groups}`,
		`  Sections: ${counts.sections}, Topics: ${counts.topics}, Fields: ${counts.fields}`,
		`  Group→section assignments: ${counts.assignments}`,
		'The database will then contain only the five Groups A–E; no tour content remains.'
	].join('\n');
}

/**
 * Drops every user table — including the migration journal — and re-applies
 * every committed migration, leaving an empty schema. Foreign keys are disabled
 * for the drop so table order does not matter; no rows survive.
 */
export function wipeDatabase(db: SusaninDatabase): void {
	db.run(sql`PRAGMA foreign_keys = OFF`);
	try {
		const tables = db.all<{ name: string }>(
			sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
		);
		db.transaction((tx) => {
			for (const table of tables) {
				tx.run(sql`DROP TABLE IF EXISTS ${sql.identifier(table.name)}`);
			}
		});
	} finally {
		db.run(sql`PRAGMA foreign_keys = ON`);
	}

	applyMigrations(db);
}
