import { sql } from 'drizzle-orm';
import { applyMigrations, type SusaninDatabase } from '../db';
import {
	accountCounts,
	countRows,
	fieldStateCounts,
	membershipCount,
	type AccountCounts,
	type FieldStateCounts
} from '../db/counts';
import {
	groupSections,
	groups,
	inviteAttempts,
	sections,
	topicFields,
	topics
} from '../db/schema';

/** Everything an explicit wipe destroys, for the prod confirmation prompt. */
export type WipeCounts = {
	accounts: AccountCounts;
	memberships: number;
	fieldStates: FieldStateCounts;
	inviteAttempts: number;
	groups: number;
	sections: number;
	topics: number;
	fields: number;
	assignments: number;
};

/** The counts for a database file that is absent or not initialized yet. */
export const EMPTY_WIPE_COUNTS: WipeCounts = {
	accounts: { total: 0, learners: 0, admins: 0 },
	memberships: 0,
	fieldStates: { total: 0, learned: 0, unlearned: 0 },
	inviteAttempts: 0,
	groups: 0,
	sections: 0,
	topics: 0,
	fields: 0,
	assignments: 0
};

/** The exact rows a wipe would destroy, read before anything is touched. */
export function wipeCounts(db: SusaninDatabase): WipeCounts {
	return {
		accounts: accountCounts(db),
		memberships: membershipCount(db),
		fieldStates: fieldStateCounts(db),
		inviteAttempts: countRows(db, inviteAttempts),
		groups: countRows(db, groups),
		sections: countRows(db, sections),
		topics: countRows(db, topics),
		fields: countRows(db, topicFields),
		assignments: countRows(db, groupSections)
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
