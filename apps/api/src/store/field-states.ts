import { and, eq } from 'drizzle-orm';
import type { FieldKey, FieldStateValue } from '@susanin/shared';
import type { SusaninDatabase } from '../db';
import { fieldStates } from '../db/schema';

export type MilestoneFieldStates = Partial<Record<FieldKey, FieldStateValue>>;

/**
 * Replaces one milestone's verdicts for one account in a single transaction.
 * A partial card is never persisted by the card flow; this function is the
 * single write seam for a whole milestone.
 */
export function writeMilestoneFieldStates(
	db: SusaninDatabase,
	input: {
		accountId: number;
		milestoneId: number;
		gradedAt: number;
		states: MilestoneFieldStates;
	}
): void {
	const rows = Object.entries(input.states).map(([fieldKey, value]) => ({
		accountId: input.accountId,
		milestoneId: input.milestoneId,
		fieldKey: fieldKey as FieldKey,
		value: value as FieldStateValue,
		gradedAt: input.gradedAt
	}));

	db.transaction((tx) => {
		tx.delete(fieldStates)
			.where(
				and(
					eq(fieldStates.accountId, input.accountId),
					eq(fieldStates.milestoneId, input.milestoneId)
				)
			)
			.run();

		if (rows.length > 0) {
			tx.insert(fieldStates).values(rows).run();
		}
	});
}
