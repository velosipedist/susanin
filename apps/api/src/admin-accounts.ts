import { eq } from 'drizzle-orm';
import type { SusaninDatabase } from './db';
import { accounts } from './db/schema';

/** An account as the admin read models need it. */
export type AdminAccountRecord = {
	id: number;
	telegramId: number;
	displayName: string;
};

const adminAccountColumns = {
	id: accounts.id,
	telegramId: accounts.telegramId,
	displayName: accounts.displayName
};

/** Every account, ordered by display name then Telegram id. */
export function loadAdminAccounts(db: SusaninDatabase): AdminAccountRecord[] {
	return db
		.select(adminAccountColumns)
		.from(accounts)
		.orderBy(accounts.displayName, accounts.telegramId)
		.all();
}

/** One account by Telegram id, or null when absent. */
export function findAdminAccount(
	db: SusaninDatabase,
	telegramId: number
): AdminAccountRecord | null {
	return (
		db
			.select(adminAccountColumns)
			.from(accounts)
			.where(eq(accounts.telegramId, telegramId))
			.get() ?? null
	);
}
