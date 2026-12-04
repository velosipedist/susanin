import { isNotNull, sql } from 'drizzle-orm';
import type { SusaninDatabase } from '../db';
import { insertMissingGroups } from '../db/groups';
import {
	accounts,
	fieldStates,
	groupSections,
	inviteAttempts,
	sections,
	topics
} from '../db/schema';
import { progressCounts } from '../import/import-content';

/** Everything a reset destroys, for the prod confirmation prompt. */
export type DestructionCounts = {
	accounts: { total: number; learners: number; admins: number };
	memberships: number;
	fieldStates: { total: number; learned: number; unlearned: number };
	sections: number;
	topics: number;
};

/** The exact rows a reset would destroy, read before anything is touched. */
export function destructionCounts(db: SusaninDatabase): DestructionCounts {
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
	const progress = progressCounts(db);
	const sectionCount = db.select({ count: sql<number>`count(*)` }).from(sections).get();
	const topicCount = db.select({ count: sql<number>`count(*)` }).from(topics).get();

	return {
		accounts: { total: totalAccounts, learners: totalAccounts - admins, admins },
		memberships: memberships?.count ?? 0,
		fieldStates: {
			total: progress.total,
			learned: progress.learned,
			unlearned: progress.unlearned
		},
		sections: sectionCount?.count ?? 0,
		topics: topicCount?.count ?? 0
	};
}

/** The destruction summary shown before the typed prod confirmation. */
export function formatDestructionSummary(counts: DestructionCounts): string {
	const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
	return (
		'db:reset will wipe the prod database down to the five Groups A–E:\n' +
		`  Accounts: ${counts.accounts.total} (${plural(counts.accounts.learners, 'learner')}, ${plural(counts.accounts.admins, 'admin')})\n` +
		`  Group memberships: ${counts.memberships}\n` +
		`  Field States: ${counts.fieldStates.total} (${counts.fieldStates.learned} learned, ${counts.fieldStates.unlearned} unlearned)\n` +
		`  Sections: ${counts.sections}, Topics: ${counts.topics}\n` +
		'Content is then imported from the YAML file.'
	);
}

/**
 * Wipes all data down to structure and ensures the five Groups A–E, in one
 * transaction. Deleting Topics cascades their six Fields — the never-deleted
 * trigger only guards direct deletes while the Topic exists — and Accounts
 * carry their Group memberships with them.
 */
export function wipeToGroups(db: SusaninDatabase): void {
	db.transaction((tx) => {
		tx.delete(fieldStates).run();
		tx.delete(accounts).run();
		tx.delete(inviteAttempts).run();
		tx.delete(groupSections).run();
		tx.delete(topics).run();
		tx.delete(sections).run();
		insertMissingGroups(tx);
	});
}
