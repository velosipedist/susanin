import type { SusaninDatabase } from '../db';
import {
	accountCounts,
	countRows,
	fieldStateCounts,
	membershipCount,
	type AccountCounts,
	type FieldStateCounts
} from '../db/counts';
import { insertMissingGroups } from '../db/groups';
import {
	accounts,
	fieldStates,
	groupSections,
	inviteAttempts,
	sections,
	topics
} from '../db/schema';

/** Everything a reset destroys, for the prod confirmation prompt. */
export type DestructionCounts = {
	accounts: AccountCounts;
	memberships: number;
	fieldStates: FieldStateCounts;
	sections: number;
	topics: number;
};

/** The exact rows a reset would destroy, read before anything is touched. */
export function destructionCounts(db: SusaninDatabase): DestructionCounts {
	return {
		accounts: accountCounts(db),
		memberships: membershipCount(db),
		fieldStates: fieldStateCounts(db),
		sections: countRows(db, sections),
		topics: countRows(db, topics)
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
