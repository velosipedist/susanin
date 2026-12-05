import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema';

export type SusaninDatabase = BetterSQLite3Database<typeof schema>;

export type DatabaseHandle = {
	db: SusaninDatabase;
	close(): void;
};

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Applies every committed migration; shared by opening and the explicit wipe. */
export function applyMigrations(db: SusaninDatabase): void {
	migrate(db, { migrationsFolder });
}

/**
 * Opens a SQLite database and applies every committed migration. Tests pass
 * `:memory:` to get a fresh database per test; the server passes a file outside
 * the checkout (ADR 0002).
 */
export function openDatabase(file = ':memory:'): DatabaseHandle {
	const isMemory = file === ':memory:';

	if (!isMemory) {
		mkdirSync(dirname(file), { recursive: true });
	}

	const sqlite = new Database(file);
	sqlite.pragma('foreign_keys = ON');

	if (!isMemory) {
		sqlite.pragma('journal_mode = WAL');
	}

	const db = drizzle(sqlite, { schema });
	applyMigrations(db);

	return {
		db,
		close() {
			sqlite.close();
		}
	};
}

/**
 * Runs a read against a database file without creating it: when the file is
 * missing, an empty in-memory database yields the same zero counts, so an
 * aborted first boot leaves nothing behind.
 */
export function withExistingDatabase<T>(
	file: string,
	read: (db: SusaninDatabase) => T
): T {
	const { db, close } = openDatabase(existsSync(file) ? file : ':memory:');
	try {
		return read(db);
	} finally {
		close();
	}
}
