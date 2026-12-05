import { GROUPS, type Group } from '@susanin/shared';
import type { SusaninDatabase } from './index';
import { groups } from './schema';

/** The canonical Groups A–E that the database does not yet store, in order. */
export function missingGroups(db: SusaninDatabase): Group[] {
	const stored = new Set(
		db.select({ name: groups.name }).from(groups).all().map((row) => row.name)
	);
	return GROUPS.filter((group) => !stored.has(group));
}

/**
 * Inserts any of the five Groups A–E that are missing, leaving existing ones
 * untouched. Accepts anything that can insert so provisioning and reset share
 * one path, each inside its own transaction.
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
