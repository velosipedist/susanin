import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stringify } from 'yaml';
import { FIELD_KEYS } from '@susanin/shared';
import { confirmYesNo } from '../confirm';
import {
	parseContent,
	type ContentField,
	type ContentFile,
	type ContentSection,
	type ContentTopic
} from '../import/content';
import { parseBriefPdf, type ExtractedSection } from './brief-pdf';
import {
	FIELD_SYSTEM_PROMPT,
	requestCompletion,
	topicUserPrompt,
	type DeepSeekConfig
} from './deepseek';
import { ExtractionError, parseFieldJson } from './fields';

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
	overwriteExistingTopics?: boolean;
	interactive?: boolean;
	onProgress?: (message: string) => void;
	onWarning?: (message: string) => void;
};

/**
 * Extraction's happy path: parse the Brief PDF, author the six Fields for every
 * detected Topic with one sequential DeepSeek call each, validate the result
 * against the import's schema, and write the content YAML. Re-runs are safe:
 * Topics already present under the same Section number and name are skipped
 * verbatim (keeping their stored Side) unless overwrite is requested, and the
 * output is always merged — existing Groups, Sections absent from this Brief,
 * and undetected existing Topics survive. An interactive run asks the overwrite
 * question before any API spend; non-TTY runs default to skipping. New Sections
 * are left unassigned and new Sides unset — the Syllabus cache arrives in a
 * later ticket. Never opens the database.
 */
export async function extractContent(input: ExtractInput): Promise<ExtractionReport> {
	const sections = await parseBriefPdf(readBrief(input.briefPath));
	if (sections.length === 0) {
		input.onWarning?.('No Sections were detected in the Brief.');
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

	const out: Array<Record<string, unknown>> = [];
	let done = 0;

	for (const section of sections) {
		if (section.topics.length === 0) {
			input.onWarning?.(`Section ${section.number} – ${section.name} has no detected Topics.`);
		}
		const stored = storedSections.get(section.number);
		const detectedNames = new Set(section.topics.map((topic) => topic.name));
		const topics: Array<Record<string, unknown>> = [];
		for (const topic of section.topics) {
			const previous = stored?.topics.find((storedTopic) => storedTopic.name === topic.name);
			if (previous && skipExisting) {
				topics.push(storedTopicEntry(previous));
				continue;
			}
			done += 1;
			input.onProgress?.(`[${done}/${totalToProcess}] ${topic.name} (Section ${section.number})`);
			const content = await requestCompletion(input.config, [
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
			]);
			const fields = parseFieldJson(content);
			topics.push({
				name: topic.name,
				fields: Object.fromEntries(FIELD_KEYS.map((key) => [key, fieldEntry(fields[key])]))
			});
		}
		// A parser regression must never delete authored content: existing Topics
		// this run failed to detect are kept, appended after the detected ones.
		const undetected = (stored?.topics ?? []).filter((storedTopic) => !detectedNames.has(storedTopic.name));
		if (undetected.length > 0) {
			input.onWarning?.(
				`Section ${section.number} keeps existing Topics the Brief did not detect: ${undetected.map((topic) => topic.name).join(', ')}.`
			);
			topics.push(...undetected.map(storedTopicEntry));
		}
		out.push(sectionEntry(section.number, section.name, stored?.group ?? null, topics));
	}

	// Sections absent from this Brief survive verbatim, Groups included.
	const detectedNumbers = new Set(sections.map((section) => section.number));
	for (const stored of existing?.sections ?? []) {
		if (!detectedNumbers.has(stored.number)) {
			out.push(sectionEntry(stored.number, stored.name, stored.group, stored.topics.map(storedTopicEntry)));
		}
	}
	out.sort((left, right) => (left.number as number) - (right.number as number));

	const yamlText = stringify({ sections: out });
	// The import's schema is the contract: validate before anything is written.
	const validated = parseContent(yamlText);
	mkdirSync(dirname(input.outPath), { recursive: true });
	writeFileSync(input.outPath, yamlText, 'utf8');
	return reportOf(validated);
}

/** Reads the Brief PDF, naming a missing file as a typed Extraction error. */
function readBrief(briefPath: string): Uint8Array {
	try {
		return new Uint8Array(readFileSync(briefPath));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new ExtractionError(`Brief PDF not found at ${briefPath}.`);
		}
		throw error;
	}
}

/**
 * Reads the existing output file through the import's schema, so an invalid
 * file is a typed ContentFormatError and nothing is written over it. A missing
 * file means a first run.
 */
function readExisting(outPath: string): ContentFile | null {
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
function storedTopicEntry(topic: ContentTopic): Record<string, unknown> {
	return {
		name: topic.name,
		...(topic.side ? { side: topic.side } : {}),
		fields: Object.fromEntries(FIELD_KEYS.map((key) => [key, fieldEntry(topic.fields[key])]))
	};
}

/** One Section as YAML; an absent Group stays omitted, never invented. */
function sectionEntry(
	number: number,
	name: string,
	group: ContentSection['group'],
	topics: Array<Record<string, unknown>>
): Record<string, unknown> {
	return { number, name, ...(group ? { group } : {}), topics };
}

/** One Field as YAML: marked not applicable, authored text, or unwritten {}. */
function fieldEntry(field: ContentField): Record<string, unknown> {
	if (field.notApplicable) return { notApplicable: true };
	if (field.text.trim() !== '') return { text: field.text };
	return {};
}

function reportOf(content: ContentFile): ExtractionReport {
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
				else if (field.text.trim() !== '') authoredFieldCount += 1;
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

/** Human-readable summary of what one Extraction run wrote. */
export function formatExtractionReport(report: ExtractionReport): string {
	return [
		`Extracted ${report.sectionCount} sections and ${report.topicCount} topics.`,
		`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} marked not applicable, ${report.unwrittenFieldCount} unwritten.`
	].join('\n');
}
