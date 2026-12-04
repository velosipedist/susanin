import { GROUPS } from '@susanin/shared';
import type { SusaninDatabase } from './index';
import { groups } from './schema';

/**
 * Inserts any of the five Groups A–E that are missing, leaving existing ones
 * untouched. Accepts anything that can insert so provisioning (its own
 * transaction) and seeding (inside the content transaction) share one path.
 */
export function insertMissingGroups(db: Pick<SusaninDatabase, 'insert'>): void {
	for (const group of GROUPS) {
		db.insert(groups).values({ name: group }).onConflictDoNothing().run();
	}
}

/**
 * Ensures the five Groups A–E exist, creating any that are missing and leaving
 * existing ones untouched. Groups are structure: provisioning owns them, and
 * content import follows them rather than creating them.
 */
export function ensureGroups(db: SusaninDatabase): void {
	db.transaction((tx) => insertMissingGroups(tx));
}
