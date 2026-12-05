import { readFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { FIELD_KEYS, type FieldKey, type Group, type Side } from '@susanin/shared';
import {
	parseContent,
	type ContentField,
	type ContentFile,
	type ContentSection,
	type ContentTopic
} from '../content';
import type { ExtractedSection, ExtractedTopic } from './brief-pdf';
import {
	FIELD_SYSTEM_PROMPT,
	requestCompletion,
	topicUserPrompt,
	type ChatMessage,
	type DeepSeekConfig
} from './deepseek';
import { assertFieldLengths, ExtractionError, parseFieldJson } from './fields';

/** Per-Topic content budget: one re-attempt after a content failure, then crash. */
const MAX_CONTENT_ATTEMPTS = 2;

/** One Field as written to YAML: marked not applicable, authored text, or unwritten {}. */
type FieldEntry = { text?: string; notApplicable?: true };

/** One Topic as written to YAML; an absent Side stays omitted, never invented. */
export type TopicEntry = { name: string; side?: Side; fields: Record<FieldKey, FieldEntry> };

/** One Section as written to YAML; an absent Group stays omitted, an explicit null stays null. */
type SectionEntry = { number: number; name: string; group?: Group | null; topics: TopicEntry[] };

/**
 * Authors one Topic's six Fields with the content failure budget: malformed or
 * whitespace-only JSON, or a Field over the 500-character hard limit, gets
 * exactly one re-attempt; a second failure crashes immediately. Transport errors
 * are retried inside requestCompletion and propagate here as a crash.
 */
export async function authorFields(
	config: DeepSeekConfig,
	section: ExtractedSection,
	topic: ExtractedTopic
): Promise<Record<FieldKey, ContentField>> {
	const messages: ChatMessage[] = [
		{ role: 'system', content: FIELD_SYSTEM_PROMPT },
		{
			role: 'user',
			content: topicUserPrompt({
				sectionNumber: section.number,
				sectionName: section.name,
				topicName: topic.name,
				briefText: topic.text
			})
		}
	];
	for (let attempt = 0; ; attempt += 1) {
		const content = await requestCompletion(config, messages);
		try {
			const fields = parseFieldJson(content);
			assertFieldLengths(fields);
			return fields;
		} catch (error) {
			if (!(error instanceof ExtractionError)) throw error;
			if (attempt === MAX_CONTENT_ATTEMPTS - 1) throw error;
		}
	}
}

/** The stored Topic with the given name under a Section, if present. */
export function findStoredTopic(
	stored: ContentSection | undefined,
	name: string
): ContentTopic | undefined {
	return stored?.topics.find((topic) => topic.name === name);
}

export type ContentWriteOptions = {
	onWarning?: (message: string) => void;
	/** Initial Group per detected Section that has no stored group key. */
	bootstrapGroups?: ReadonlyMap<number, Group>;
};

/**
 * Builds the merged YAML sections from completed work. On a successful run every
 * detected Topic is completed; on a crash an incomplete Topic keeps its stored
 * entry if present (never deleting authored content) or is omitted if new.
 * Undetected existing Topics and Sections absent from the Brief are preserved.
 * A stored group key always wins, including an explicit null; only a missing key
 * falls back to the bootstrap map.
 */
function buildOutput(
	sections: ExtractedSection[],
	storedSections: Map<number, ContentSection>,
	completed: Map<number, Map<string, TopicEntry>>,
	options: ContentWriteOptions = {}
): SectionEntry[] {
	const { onWarning, bootstrapGroups } = options;
	const out: SectionEntry[] = [];
	for (const section of sections) {
		const stored = storedSections.get(section.number);
		const completedTopics = completed.get(section.number);
		const detectedNames = new Set(section.topics.map((topic) => topic.name));
		const topics: TopicEntry[] = [];
		for (const topic of section.topics) {
			const entry = completedTopics?.get(topic.name);
			if (entry) {
				topics.push(entry);
				continue;
			}
			const previous = findStoredTopic(stored, topic.name);
			if (previous) topics.push(storedTopicEntry(previous));
		}
		// A parser regression must never delete authored content: existing Topics
		// this run failed to detect are kept, appended after the detected ones.
		const undetected = (stored?.topics ?? []).filter((storedTopic) => !detectedNames.has(storedTopic.name));
		if (undetected.length > 0) {
			onWarning?.(
				`Section ${section.number} keeps existing Topics the Brief did not detect: ${undetected.map((topic) => topic.name).join(', ')}.`
			);
			topics.push(...undetected.map(storedTopicEntry));
		}
		const group =
			stored?.group !== undefined ? stored.group : bootstrapGroups?.get(section.number);
		out.push(sectionEntry(section.number, section.name, group, topics));
	}

	// Sections absent from this Brief survive verbatim, Groups included.
	const detectedNumbers = new Set(sections.map((section) => section.number));
	for (const stored of storedSections.values()) {
		if (!detectedNumbers.has(stored.number)) {
			out.push(sectionEntry(stored.number, stored.name, stored.group, stored.topics.map(storedTopicEntry)));
		}
	}
	out.sort((left, right) => left.number - right.number);
	return out;
}

/** Serialises the merged Sections and validates them through the import's schema. */
export function serializeContent(
	sections: ExtractedSection[],
	storedSections: Map<number, ContentSection>,
	completed: Map<number, Map<string, TopicEntry>>,
	options: ContentWriteOptions = {}
): { text: string; content: ContentFile } {
	const text = stringify({ sections: buildOutput(sections, storedSections, completed, options) });
	return { text, content: parseContent(text) };
}

/** Detected Topics not completed before a crash, named for the stderr summary. */
export function missingTopics(
	sections: ExtractedSection[],
	completed: Map<number, Map<string, TopicEntry>>
): string[] {
	const missing: string[] = [];
	for (const section of sections) {
		const done = completed.get(section.number);
		for (const topic of section.topics) {
			if (!done?.has(topic.name)) missing.push(`Section ${section.number} – ${topic.name}`);
		}
	}
	return missing;
}

/**
 * Reads the existing output file through the import's schema, so an invalid
 * file is a typed ContentFormatError and nothing is written over it. A missing
 * file means a first run.
 */
export function readExisting(outPath: string): ContentFile | null {
	let text: string;
	try {
		text = readFileSync(outPath, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
	return parseContent(text);
}

/** A stored Topic as YAML, verbatim: its Side and every Field state survive. */
function storedTopicEntry(topic: ContentTopic): TopicEntry {
	return {
		name: topic.name,
		...(topic.side ? { side: topic.side } : {}),
		fields: fieldEntries(topic.fields)
	};
}

/** One Section as YAML; an absent Group stays omitted, an explicit null is written. */
function sectionEntry(
	number: number,
	name: string,
	group: Group | null | undefined,
	topics: TopicEntry[]
): SectionEntry {
	return { number, name, ...(group === undefined ? {} : { group }), topics };
}

/** All six Fields as YAML entries, in the canonical key order. */
export function fieldEntries(fields: Record<FieldKey, ContentField>): Record<FieldKey, FieldEntry> {
	const entries = {} as Record<FieldKey, FieldEntry>;
	for (const key of FIELD_KEYS) {
		entries[key] = fieldEntry(fields[key]);
	}
	return entries;
}

/** One Field as YAML: marked not applicable, authored text, or unwritten {}. */
function fieldEntry(field: ContentField): FieldEntry {
	if (field.notApplicable) return { notApplicable: true };
	if (isAuthored(field)) return { text: field.text };
	return {};
}

/** A Field counts as authored when it carries non-whitespace text. */
function isAuthored(field: ContentField): boolean {
	return field.text.trim() !== '';
}
