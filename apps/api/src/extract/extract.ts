import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stringify } from 'yaml';
import { FIELD_KEYS, type FieldKey, type Group, type Side } from '@susanin/shared';
import { confirmYesNo } from '../confirm';
import {
	parseContent,
	type ContentField,
	type ContentFile,
	type ContentSection,
	type ContentTopic
} from '../import/content';
import { parseBriefPdf, type ExtractedSection, type ExtractedTopic } from './brief-pdf';
import {
	FIELD_SYSTEM_PROMPT,
	requestCompletion,
	topicUserPrompt,
	type ChatMessage,
	type DeepSeekConfig
} from './deepseek';
import { assertFieldLengths, ExtractionError, parseFieldJson } from './fields';
import { readPdfFile } from './pdf-text';
import { matchSide, readSyllabusCache, syllabusCachePath, writeSyllabusCache } from './syllabus';
import { parseSyllabusPdf, type SyllabusCache } from './syllabus-pdf';

export type ExtractionReport = {
	sectionCount: number;
	topicCount: number;
	authoredFieldCount: number;
	notApplicableFieldCount: number;
	unwrittenFieldCount: number;
};

export type ExtractInput = {
	briefPath: string;
	outPath: string;
	config: DeepSeekConfig;
	syllabusPath?: string;
	overwriteExistingTopics?: boolean;
	interactive?: boolean;
	onProgress?: (message: string) => void;
	onWarning?: (message: string) => void;
};

/** Per-Topic content budget: one re-attempt after a content failure, then crash. */
const MAX_CONTENT_ATTEMPTS = 2;

/** One Field as written to YAML: marked not applicable, authored text, or unwritten {}. */
type FieldEntry = { text?: string; notApplicable?: true };

/** One Topic as written to YAML; an absent Side stays omitted, never invented. */
export type TopicEntry = { name: string; side?: Side; fields: Record<FieldKey, FieldEntry> };

/** One Section as written to YAML; an absent Group stays omitted, an explicit null stays null. */
type SectionEntry = { number: number; name: string; group?: Group | null; topics: TopicEntry[] };

/**
 * Extraction's happy path: parse the Brief PDF, author the six Fields for every
 * detected Topic with one sequential DeepSeek call each, validate the result
 * against the import's schema, and write the content YAML. Re-runs are safe:
 * Topics already present under the same Section number and name are skipped
 * verbatim (keeping their stored Side) unless overwrite is requested, and the
 * output is always merged — existing Groups, Sections absent from this Brief,
 * and undetected existing Topics survive. An interactive run asks the overwrite
 * question before any API spend; non-TTY runs default to skipping.
 *
 * A long run survives transient blips (per-Topic transport retry) and surfaces
 * broken Topics (one content re-attempt, then crash). On any crash the YAML of
 * all completed Topics is written, a stderr summary lists what is missing, and
 * the error propagates for a non-zero exit. New Sections are left unassigned.
 * Sides come only from the Syllabus: `--syllabus` parses the table into a local
 * cache (always rebuilt), a run without the flag reuses an existing cache, and
 * neither leaves every Side unset. A new Topic's Side is its normalized-exact
 * cache match; unmatched names stay null and are listed in a stderr warning.
 * Never opens the database.
 */
export async function extractContent(input: ExtractInput): Promise<ExtractionReport> {
	const sections = await parseBriefPdf(readPdfFile(input.briefPath, 'Brief PDF'));
	if (sections.length === 0) {
		input.onWarning?.('No Sections were detected in the Brief.');
	}

	// Sides come only from the Syllabus cache: the flag rebuilds it, no flag reuses
	// an existing one, and neither leaves it null so every Side stays unset.
	const cachePath = syllabusCachePath(input.outPath);
	let cache: SyllabusCache | null;
	if (input.syllabusPath) {
		cache = await parseSyllabusPdf(readPdfFile(input.syllabusPath, 'Syllabus PDF'));
		writeSyllabusCache(cachePath, cache);
	} else {
		cache = readSyllabusCache(cachePath);
	}

	const existing = readExisting(input.outPath);
	const storedSections = new Map((existing?.sections ?? []).map((section) => [section.number, section]));
	const totalDetected = sections.reduce((count, section) => count + section.topics.length, 0);
	const existingMatches = countExistingMatches(sections, storedSections);

	let overwrite = input.overwriteExistingTopics === true;
	if (existing && input.interactive && !overwrite) {
		overwrite = await confirmYesNo(
			`${existingMatches} existing topics will be skipped, ${totalDetected - existingMatches} will be processed. Overwrite existing topics? [y/N]`
		);
	}
	const skipExisting = !overwrite;
	const totalToProcess = skipExisting ? totalDetected - existingMatches : totalDetected;
	if (skipExisting && existingMatches > 0) {
		input.onProgress?.(`Skipping ${existingMatches} existing topics.`);
	}

	// Completed work, keyed by Section number then Topic name, so a crash can
	// write exactly the Topics finished so far and name the rest as missing.
	const completed = new Map<number, Map<string, TopicEntry>>();
	// New Topics the Syllabus does not name, for the unmatched-names warning.
	const unmatched: string[] = [];
	let done = 0;
	// Wrapped so even a falsy thrown value is recognised as a crash.
	let crash: { error: unknown } | null = null;

	try {
		for (const section of sections) {
			if (section.topics.length === 0) {
				input.onWarning?.(`Section ${section.number} – ${section.name} has no detected Topics.`);
			}
			const stored = storedSections.get(section.number);
			const completedTopics = new Map<string, TopicEntry>();
			completed.set(section.number, completedTopics);
			for (const topic of section.topics) {
				const previous = findStoredTopic(stored, topic.name);
				if (previous && skipExisting) {
					completedTopics.set(topic.name, storedTopicEntry(previous));
					continue;
				}
				done += 1;
				input.onProgress?.(`[${done}/${totalToProcess}] ${topic.name} (Section ${section.number})`);
				const fields = await authorFields(input.config, section, topic);
				let side: Side | null = null;
				if (cache) {
					const match = matchSide(cache, section.number, topic.name);
					side = match.side;
					if (!match.matched) unmatched.push(`Section ${section.number} – ${topic.name}`);
				}
				completedTopics.set(topic.name, {
					name: topic.name,
					...(side ? { side } : {}),
					fields: fieldEntries(fields)
				});
			}
		}
	} catch (error) {
		crash = { error };
	}

	if (cache && unmatched.length > 0) {
		input.onWarning?.(
			`No Syllabus match for ${unmatched.length} Topics; their Sides stay unset: ${unmatched.join('; ')}.`
		);
	}

	// The import's schema is the contract: validate before anything is written.
	const { text: yamlText, content: validated } = serializeContent(
		sections,
		storedSections,
		completed,
		{ onWarning: input.onWarning }
	);

	if (crash) {
		const completedCount = [...completed.values()].reduce((count, topics) => count + topics.size, 0);
		// Crash-safe: preserve every completed Topic (and any existing content),
		// but never create a file when a first run finished nothing.
		if (completedCount > 0 || existing) {
			writeOutput(input.outPath, yamlText);
		}
		const missing = missingTopics(sections, completed);
		input.onWarning?.(
			`Crashed after ${completedCount} completed topics; ${missing.length} missing: ${missing.join('; ')}.`
		);
		throw crash.error;
	}

	writeOutput(input.outPath, yamlText);
	return reportOf(validated);
}

/** Writes the YAML, creating the output's parent directories when missing. */
function writeOutput(outPath: string, yamlText: string): void {
	mkdirSync(dirname(outPath), { recursive: true });
	writeFileSync(outPath, yamlText, 'utf8');
}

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
export function buildOutput(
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

/** Detected Topics already present under the same Section number and name. */
function countExistingMatches(
	sections: ExtractedSection[],
	storedSections: Map<number, ContentSection>
): number {
	let count = 0;
	for (const section of sections) {
		const stored = storedSections.get(section.number);
		if (!stored) continue;
		const names = new Set(stored.topics.map((topic) => topic.name));
		for (const topic of section.topics) {
			if (names.has(topic.name)) count += 1;
		}
	}
	return count;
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

/** Counts the validated file's Sections, Topics and Field states for the report. */
export function reportOf(content: ContentFile): ExtractionReport {
	let topicCount = 0;
	let authoredFieldCount = 0;
	let notApplicableFieldCount = 0;
	let unwrittenFieldCount = 0;
	for (const section of content.sections) {
		for (const topic of section.topics) {
			topicCount += 1;
			for (const key of FIELD_KEYS) {
				const field = topic.fields[key];
				if (field.notApplicable) notApplicableFieldCount += 1;
				else if (isAuthored(field)) authoredFieldCount += 1;
				else unwrittenFieldCount += 1;
			}
		}
	}
	return {
		sectionCount: content.sections.length,
		topicCount,
		authoredFieldCount,
		notApplicableFieldCount,
		unwrittenFieldCount
	};
}

/** Human-readable summary of what one content-authoring run wrote. */
export function formatExtractionReport(
	report: ExtractionReport,
	verb: 'Extracted' | 'Parsed' = 'Extracted'
): string {
	return [
		`${verb} ${report.sectionCount} sections and ${report.topicCount} topics.`,
		`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} marked not applicable, ${report.unwrittenFieldCount} unwritten.`
	].join('\n');
}
