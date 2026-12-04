import { GROUPS } from '@susanin/shared';
import type { SusaninDatabase } from './index';
import { groups } from './schema';

/**
 * Ensures the five Groups A–E exist, creating any that are missing and leaving
 * existing ones untouched. Groups are structure: provisioning owns them, and
 * content import follows them rather than creating them.
 */
export function ensureGroups(db: SusaninDatabase): void {
	db.transaction((tx) => {
		for (const group of GROUPS) {
			tx.insert(groups).values({ name: group }).onConflictDoNothing().run();
		}
	});
}
