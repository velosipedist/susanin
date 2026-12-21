import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { getTableName, is, sql } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from './schema';

export type SusaninDatabase = BetterSQLite3Database<typeof schema>;

export type DatabaseHandle = {
	db: SusaninDatabase;
	close(): void;
};

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Runs `work` with SQLite foreign-key enforcement suspended and restores it
 * afterwards. SQLite ignores PRAGMA changes inside a transaction, so the
 * transaction must run inside `work`; this lets schema rebuilds drop and
 * recreate tables without cascading into rows owned by other tables.
 */
export function withForeignKeysDisabled(db: SusaninDatabase, work: () => void): void {
	db.run(sql`PRAGMA foreign_keys = OFF`);
	try {
		work();
	} finally {
		db.run(sql`PRAGMA foreign_keys = ON`);
	}
}

/** Applies every committed migration; shared by opening and the explicit wipe. */
export function applyMigrations(db: SusaninDatabase): void {
	withForeignKeysDisabled(db, () => migrate(db, { migrationsFolder }));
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
 * Runs a read against a database file without creating or migrating it: when
 * the file is missing, an empty in-memory database yields the same zero counts,
 * so an aborted first boot leaves nothing behind. The caller checks readiness
 * first, because the read assumes a migrated schema.
 */
export function withExistingDatabase<T>(
	file: string,
	read: (db: SusaninDatabase) => T
): T {
	if (!existsSync(file)) {
		const { db, close } = openDatabase(':memory:');
		try {
			return read(db);
		} finally {
			close();
		}
	}

	const sqlite = new Database(file, { readonly: true, fileMustExist: true });
	try {
		return read(drizzle(sqlite, { schema }));
	} finally {
		sqlite.close();
	}
}

/** The tables a fully migrated database has; no tour data is implied. */
const REQUIRED_TABLES = Object.values(schema)
	.filter((value) => is(value, SQLiteTable))
	.map((table) => getTableName(table));

export type DatabaseReadiness =
	| { status: 'ready' }
	| { status: 'missing' }
	| { status: 'uninitialized'; reason: string };

/** The names a read-only query returns in its single `name` column. */
function readNameSet(sqlite: Database.Database, query: string): Set<string> {
	return new Set(sqlite.prepare(query).all().map((row) => (row as { name: string }).name));
}

/**
 * Reads a database file read-only to prove the schema exists before a command
 * opens a write handle. A missing file stays missing; an empty or partially
 * initialized file stays untouched instead of being migrated by the readiness
 * check itself. Readiness is recomputed on every call, never stored.
 */
export function databaseReadiness(file: string): DatabaseReadiness {
	if (!existsSync(file)) return { status: 'missing' };

	let sqlite: Database.Database;
	try {
		sqlite = new Database(file, { readonly: true, fileMustExist: true });
	} catch (error) {
		return {
			status: 'uninitialized',
			reason: `the database could not be opened (${errorMessage(error)})`
		};
	}

	try {
		const tables = readNameSet(
			sqlite,
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
		);
		const missingTables = REQUIRED_TABLES.filter((table) => !tables.has(table));
		if (missingTables.length > 0) {
			return {
				status: 'uninitialized',
				reason: `the schema is incomplete (missing ${missingTables.join(', ')})`
			};
		}

		return { status: 'ready' };
	} catch (error) {
		return {
			status: 'uninitialized',
			reason: `the database could not be read (${errorMessage(error)})`
		};
	} finally {
		sqlite.close();
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
