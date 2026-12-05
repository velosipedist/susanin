import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stringify } from 'yaml';
import { parseContent, type ContentSection } from '../import/content';
import { parseBriefPdf, type ExtractedSection } from '../extract/brief-pdf';
import type { DeepSeekConfig } from '../extract/deepseek';
import {
	authorFields,
	buildOutput,
	fieldEntries,
	missingTopics,
	readExisting,
	reportOf,
	type ExtractionReport,
	type TopicEntry
} from '../extract/extract';
import { ExtractionError } from '../extract/fields';
import { readPdfFile } from '../extract/pdf-text';
import { matchSide, readSyllabusCache } from '../extract/syllabus';

export type ParseTopicsInput = {
	briefPath: string;
	sidesPath: string;
	outPath: string;
	/** Resolved on the first new Topic, so an all-skipped rerun needs no API key. */
	config: () => DeepSeekConfig;
	onProgress?: (message: string) => void;
	onWarning?: (message: string) => void;
};

/**
 * Authors the Content file from the Brief and the Sides cache. Existing Topics
 * under the same Section number and name keep their Fields, group assignment and
 * position; every Topic's Side is re-derived from the cache on every run. New
 * Topics get all six Fields authored by the model. The file is validated and
 * written through a temp file and atomic rename after each completed Topic, so a
 * crash keeps every finished Topic and loses at most the in-flight one. Sections
 * and Topics the Brief does not detect are preserved. Never opens the database.
 */
export async function parseTopics(input: ParseTopicsInput): Promise<ExtractionReport> {
	const cache = readSyllabusCache(input.sidesPath);
	if (cache === null) {
		throw new ExtractionError(
			`The Sides cache was not found at ${input.sidesPath}. Run pnpm tour:parse:sides --syllabus <pdf> --out ${input.sidesPath}.`
		);
	}

	// Read the existing Content file before any model spend: an invalid file must
	// fail without being overwritten.
	const existing = readExisting(input.outPath);
	const storedSections = new Map(
		(existing?.sections ?? []).map((section) => [section.number, section])
	);

	const sections = await parseBriefPdf(readPdfFile(input.briefPath, 'Brief PDF'));
	if (sections.length === 0) {
		input.onWarning?.('No Sections were detected in the Brief.');
	}

	const totalToProcess = sections.reduce((count, section) => {
		const stored = storedSections.get(section.number);
		return (
			count +
			section.topics.filter(
				(topic) => !stored?.topics.some((storedTopic) => storedTopic.name === topic.name)
			).length
		);
	}, 0);

	// Completed work, keyed by Section number then Topic name, so every finished
	// Topic can be written immediately and named after a crash.
	const completed = new Map<number, Map<string, TopicEntry>>();
	const unmatched: string[] = [];
	let done = 0;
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
				const previous = stored?.topics.find((storedTopic) => storedTopic.name === topic.name);
				const match = matchSide(cache, section.number, topic.name);
				if (!match.matched) unmatched.push(`Section ${section.number} – ${topic.name}`);

				let fields;
				if (previous) {
					fields = previous.fields;
				} else {
					done += 1;
					input.onProgress?.(`[${done}/${totalToProcess}] ${topic.name} (Section ${section.number})`);
					fields = await authorFields(input.config(), section, topic);
				}

				completedTopics.set(topic.name, {
					name: topic.name,
					...(match.side ? { side: match.side } : {}),
					fields: fieldEntries(fields)
				});
				writeCompleted(input.outPath, sections, storedSections, completed);
			}
		}
	} catch (error) {
		crash = { error };
	}

	if (unmatched.length > 0) {
		input.onWarning?.(
			`No Sides-cache match for ${unmatched.length} Topics; their Sides stay unset: ${unmatched.join('; ')}.`
		);
	}

	const yamlText = serialize(sections, storedSections, completed, input.onWarning);

	if (crash) {
		const completedCount = [...completed.values()].reduce((count, topics) => count + topics.size, 0);
		// Preserve every completed Topic (and any existing content), but never
		// create a file when a first run finished nothing.
		if (completedCount > 0 || existing) writeAtomically(input.outPath, yamlText);
		const missing = missingTopics(sections, completed);
		input.onWarning?.(
			`Crashed after ${completedCount} completed topics; ${missing.length} missing: ${missing.join('; ')}.`
		);
		throw crash.error;
	}

	writeAtomically(input.outPath, yamlText);
	return reportOf(parseContent(yamlText));
}

/** Writes the current merged Content file atomically after one completed Topic. */
function writeCompleted(
	outPath: string,
	sections: ExtractedSection[],
	storedSections: Map<number, ContentSection>,
	completed: Map<number, Map<string, TopicEntry>>
): void {
	writeAtomically(outPath, serialize(sections, storedSections, completed));
}

/** Serialises and validates the merge before anything reaches disk. */
function serialize(
	sections: ExtractedSection[],
	storedSections: Map<number, ContentSection>,
	completed: Map<number, Map<string, TopicEntry>>,
	onWarning?: (message: string) => void
): string {
	const text = stringify({ sections: buildOutput(sections, storedSections, completed, onWarning) });
	parseContent(text);
	return text;
}

/** Writes through a sibling temp file, then renames so readers see whole files only. */
function writeAtomically(outPath: string, yamlText: string): void {
	mkdirSync(dirname(outPath), { recursive: true });
	const tempPath = `${outPath}.tmp`;
	writeFileSync(tempPath, yamlText, 'utf8');
	renameSync(tempPath, outPath);
}
