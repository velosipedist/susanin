import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isSide, type Side } from '@susanin/shared';
import { ExtractionError } from './fields';
import type { SyllabusCache } from './syllabus-pdf';

/** The cache lives beside the output YAML: `_local/syllabus-cache.json` by default. */
export function syllabusCachePath(outPath: string): string {
	return join(dirname(outPath), 'syllabus-cache.json');
}

/** Writes the cache, creating parent directories when missing. */
export function writeSyllabusCache(cachePath: string, cache: SyllabusCache): void {
	mkdirSync(dirname(cachePath), { recursive: true });
	writeFileSync(cachePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
}

/**
 * Reads an existing cache; a missing file means no Syllabus has been parsed yet
 * (null). A corrupt or invalid cache is a typed Extraction error naming the path,
 * so a hand-edit typo surfaces instead of silently dropping Sides.
 */
export function readSyllabusCache(cachePath: string): SyllabusCache | null {
	let text: string;
	try {
		text = readFileSync(cachePath, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new ExtractionError(`The syllabus cache at ${cachePath} is not valid JSON.`);
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new ExtractionError(`The syllabus cache at ${cachePath} is not a JSON object.`);
	}
	const cache: SyllabusCache = {};
	for (const [key, value] of Object.entries(raw)) {
		if (value !== null && !isSide(value)) {
			throw new ExtractionError(`The syllabus cache at ${cachePath} has an invalid Side for "${key}".`);
		}
		cache[key] = value as Side | null;
	}
	return cache;
}

/**
 * Matching key for a Brief heading and a Syllabus item: case, punctuation,
 * diacritics and simple plural forms are all ignored — the earlier text importer's
 * normalisation, reused so Brief-to-Syllabus matching is deterministic and
 * exact-after-normalisation, never a fuzzy guess.
 */
export function normalizeName(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/['’`]/g, '')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.split(' ')
		.filter((word) => word.length > 0)
		.map(singularize)
		.join(' ');
}

/** Reduces a simple plural to its singular so "Piers" matches "Pier". */
function singularize(word: string): string {
	if (word.length <= 3) return word;
	if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
	if (/(ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
	if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
	return word;
}

/** One Brief Topic's match against its Section's cache entries. */
export type SideMatch = { side: Side | null; matched: boolean };

/**
 * Finds the Section's cache entry whose item name equals the Topic name after
 * normalisation. A match carries the stored Side — which may be null when the
 * Syllabus is silent, kept distinct from supplementary. No match is unmatched,
 * leaving the Side null for the caller to warn about so the admin can fix it.
 */
export function matchSide(cache: SyllabusCache, sectionNumber: number, topicName: string): SideMatch {
	const target = normalizeName(topicName);
	if (!target) return { side: null, matched: false };
	const prefix = `${sectionNumber}.`;
	for (const [key, side] of Object.entries(cache)) {
		if (key.startsWith(prefix) && normalizeName(key.slice(prefix.length)) === target) {
			return { side, matched: true };
		}
	}
	return { side: null, matched: false };
}
