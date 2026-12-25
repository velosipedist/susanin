import { sql } from 'drizzle-orm';
import { applyMigrations, withForeignKeysDisabled, type SusaninDatabase } from '../db';
import {
	accountCounts,
	countRows,
	fieldStateCounts,
	type AccountCounts,
	type FieldStateCounts
} from '../db/counts';
import {
	inviteAttempts,
	milestoneFields,
	milestones,
	sections,
	topics,
	tours
} from '../db/schema';

/** Everything an explicit wipe destroys, for the prod confirmation prompt. */
export type WipeCounts = {
	accounts: AccountCounts;
	fieldStates: FieldStateCounts;
	inviteAttempts: number;
	tours: number;
	sections: number;
	topics: number;
	milestones: number;
	fields: number;
};

/** The counts for a database file that is absent or not initialized yet. */
export const EMPTY_WIPE_COUNTS: WipeCounts = {
	accounts: { total: 0, learners: 0, admins: 0 },
	fieldStates: { total: 0, learned: 0, unlearned: 0 },
	inviteAttempts: 0,
	tours: 0,
	sections: 0,
	topics: 0,
	milestones: 0,
	fields: 0
};

/** The exact rows a wipe would destroy, read before anything is touched. */
export function wipeCounts(db: SusaninDatabase): WipeCounts {
	return {
		accounts: accountCounts(db),
		fieldStates: fieldStateCounts(db),
		inviteAttempts: countRows(db, inviteAttempts),
		tours: countRows(db, tours),
		sections: countRows(db, sections),
		topics: countRows(db, topics),
		milestones: countRows(db, milestones),
		fields: countRows(db, milestoneFields)
	};
}

/** The destruction summary shown before the typed prod confirmation. */
export function formatWipeSummary(counts: WipeCounts): string {
	const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
	return [
		'db:init --wipe will destroy every row in the prod database and recreate the schema from migrations:',
		`  Accounts: ${counts.accounts.total} (${plural(counts.accounts.learners, 'learner')}, ${plural(counts.accounts.admins, 'admin')})`,
		`  Field States: ${counts.fieldStates.total} (${counts.fieldStates.learned} learned, ${counts.fieldStates.unlearned} unlearned)`,
		`  Invite attempts: ${counts.inviteAttempts}`,
		`  Tours: ${counts.tours}`,
		`  Sections: ${counts.sections}, Topics: ${counts.topics}, Milestones: ${counts.milestones}, Fields: ${counts.fields}`,
		'The database will then contain only the migrated schema; no rows remain.'
	].join('\n');
}

/**
 * Drops every user table — including the migration journal — and re-applies
 * every committed migration, leaving an empty schema. Foreign keys are disabled
 * for the drop so table order does not matter; no rows survive.
 */
export function wipeDatabase(db: SusaninDatabase): void {
	withForeignKeysDisabled(db, () => {
		const tables = db.all<{ name: string }>(
			sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
		);
		db.transaction((tx) => {
			for (const table of tables) {
				tx.run(sql`DROP TABLE IF EXISTS ${sql.identifier(table.name)}`);
			}
		});
	});

	applyMigrations(db);
}
