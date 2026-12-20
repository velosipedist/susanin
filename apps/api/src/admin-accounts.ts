import { eq } from 'drizzle-orm';
import { isGroup, type Group } from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { accounts } from './db/schema';

/** An account that has chosen a Group, as the admin read models need it. */
export type GroupedAccount = {
	id: number;
	telegramId: number;
	displayName: string;
	group: Group;
};

const groupedAccountColumns = {
	id: accounts.id,
	telegramId: accounts.telegramId,
	displayName: accounts.displayName,
	groupName: accounts.groupName
};

function toGroupedAccount(row: {
	id: number;
	telegramId: number;
	displayName: string;
	groupName: string | null;
}): GroupedAccount | null {
	if (!isGroup(row.groupName)) return null;
	return {
		id: row.id,
		telegramId: row.telegramId,
		displayName: row.displayName,
		group: row.groupName
	};
}

/** Every account that has chosen a Group, ordered by display name then Telegram id. */
export function loadGroupedAccounts(db: SusaninDatabase): GroupedAccount[] {
	const rows = db
		.select(groupedAccountColumns)
		.from(accounts)
		.orderBy(accounts.displayName, accounts.telegramId)
		.all();

	const grouped: GroupedAccount[] = [];
	for (const row of rows) {
		const account = toGroupedAccount(row);
		if (account) grouped.push(account);
	}
	return grouped;
}

/** One account that has chosen a Group, or null when absent or ungrouped. */
export function findGroupedAccount(
	db: SusaninDatabase,
	telegramId: number
): GroupedAccount | null {
	const row = db
		.select(groupedAccountColumns)
		.from(accounts)
		.where(eq(accounts.telegramId, telegramId))
		.get();
	return row ? toGroupedAccount(row) : null;
}
