import { FIELD_KEYS, type FieldKey } from '@susanin/shared';
import type { ContentField } from '../import/content';

/** The model's answer was not usable Field JSON; nothing may be written for it. */
export class ExtractionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ExtractionError';
	}
}

/** The hard character limit per Field answer; over this is a content failure. */
export const FIELD_HARD_LIMIT = 500;

/**
 * Enforces the 500-character hard limit so it is checked, not just prompted.
 * An over-length answer is a content failure: the caller re-attempts once and
 * then crashes, exactly as for malformed JSON.
 */
export function assertFieldLengths(fields: Record<FieldKey, ContentField>): void {
	for (const key of FIELD_KEYS) {
		if (fields[key].text.length > FIELD_HARD_LIMIT) {
			throw new ExtractionError(`A Field answer exceeded the ${FIELD_HARD_LIMIT}-character hard limit.`);
		}
	}
}

/**
 * Parses the model's json_object reply into the six Fields. A missing or empty
 * entry stays Unwritten; an explicit notApplicable flag marks the Field; text is
 * authored with search citations stripped. Mirrors the import's field semantics:
 * notApplicable is never inferred from empty text.
 */
export function parseFieldJson(content: string): Record<FieldKey, ContentField> {
	let raw: unknown;
	try {
		raw = JSON.parse(content);
	} catch {
		throw new ExtractionError('The model returned malformed JSON; no Fields could be read.');
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new ExtractionError('The model reply was not a JSON object of Fields.');
	}

	const entries = raw as Record<string, unknown>;
	const fields = {} as Record<FieldKey, ContentField>;
	for (const key of FIELD_KEYS) {
		fields[key] = toContentField(entries[key]);
	}
	return fields;
}

/** One Field entry: notApplicable wins, then authored text, else Unwritten. */
function toContentField(entry: unknown): ContentField {
	if (entry === null || entry === undefined) return { text: '', notApplicable: false };
	if (typeof entry !== 'object' || Array.isArray(entry)) {
		throw new ExtractionError('A Field entry was neither an object nor null.');
	}
	const record = entry as { text?: unknown; notApplicable?: unknown };
	if (record.notApplicable === true) return { text: '', notApplicable: true };
	const text = typeof record.text === 'string' ? stripCitations(record.text) : '';
	return { text, notApplicable: false };
}

/**
 * Removes search citations so learners read plain facts: bracketed numeric
 * references and the 【…】 markers some search answers carry. Annotations are
 * returned beside the content by the API and never enter the text.
 */
export function stripCitations(text: string): string {
	return text
		.replace(/【[^】]*】/g, '')
		.replace(/\[\d+\]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}
