import { eq, sql } from 'drizzle-orm';
import type { SusaninDatabase } from '../db';
import { fieldStateCounts, type FieldStateCounts } from '../db/counts';
import { fieldStates, milestones, topics, tours } from '../db/schema';

/** The exact Field States and affected Accounts and Tours a reset destroys. */
export type ProgressResetCounts = {
	fieldStates: FieldStateCounts;
	affectedAccounts: number;
	affectedTours: number;
};

/** Reads the reset destruction counts before anything is deleted. */
export function progressResetCounts(db: SusaninDatabase): ProgressResetCounts {
	const affectedAccounts =
		db
			.select({ count: sql<number>`count(DISTINCT ${fieldStates.accountId})` })
			.from(fieldStates)
			.get()?.count ?? 0;
	const affectedTours =
		db
			.select({ count: sql<number>`count(DISTINCT ${tours.id})` })
			.from(fieldStates)
			.innerJoin(milestones, eq(milestones.id, fieldStates.milestoneId))
			.innerJoin(topics, eq(topics.id, milestones.topicId))
			.innerJoin(tours, eq(tours.id, topics.tourId))
			.get()?.count ?? 0;

	return {
		fieldStates: fieldStateCounts(db),
		affectedAccounts,
		affectedTours
	};
}

/** The destruction summary shown before the typed prod confirmation. */
export function formatProgressResetSummary(counts: ProgressResetCounts): string {
	return [
		'tour:progress:reset will delete every Field State in the prod database:',
		`  Field States to destroy: ${counts.fieldStates.total} (${counts.fieldStates.learned} learned, ${counts.fieldStates.unlearned} unlearned)`,
		`  Affected Accounts: ${counts.affectedAccounts}`,
		`  Affected Tours: ${counts.affectedTours}`,
		'  Tours, content, Accounts, invite attempts, Quizzes, quiz progress and Admin-touched flags are kept.'
	].join('\n');
}

/** Deletes every Field State in one transaction; all other rows are untouched. */
export function resetProgress(db: SusaninDatabase): ProgressResetCounts {
	const counts = progressResetCounts(db);
	db.transaction((tx) => {
		tx.delete(fieldStates).run();
	});
	return counts;
}

/** The report printed after a reset, on both dev and prod. */
export function formatProgressResetReport(
	counts: ProgressResetCounts,
	instance: 'dev' | 'prod'
): string {
	return (
		`Deleted ${counts.fieldStates.total} Field State${counts.fieldStates.total === 1 ? '' : 's'} ` +
		`from the ${instance} database (${counts.fieldStates.learned} learned, ${counts.fieldStates.unlearned} unlearned). ` +
		'Tours, content, Accounts, invite attempts, Quizzes, quiz progress and Admin-touched flags were kept.'
	);
}
