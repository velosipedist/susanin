import { writeFileAtomically } from '../atomic-file';
import { contentReport, type ContentReport } from '../content-report';
import {
	ContentHeaderError,
	validateContentHeader,
	type ContentFile,
	type ContentHeader,
	type ContentSection,
	type ContentTopic
} from '../content';
import { parseBriefPdf, type ExtractedSection } from '../extract/brief-pdf';
import type { DeepSeekConfig } from '../extract/deepseek';
import {
	authorFields,
	fieldEntries,
	findStoredTopic,
	missingTopics,
	readExisting,
	serializeContent,
	type TopicEntry
} from '../extract/extract';
import { ExtractionError } from '../extract/fields';
import { readPdfFile } from '../extract/pdf-text';
import { matchSide, readSyllabusCache } from '../extract/syllabus';
import type { SyllabusCache } from '../extract/syllabus-pdf';
import { PipelinePrerequisiteError } from '../pipeline/checklist';

export type ParseTopicsInput = {
	briefPath: string;
	sidesPath: string;
	outPath: string;
	/** Tour Alias for a new Content file; on an existing file it must match or be omitted. */
	alias?: string;
	/** Tour display name for a new Content file; on an existing file it must match or be omitted. */
	name?: string;
	/** Called only when a Topic needs authoring, so an all-skipped rerun needs no API key. */
	config: () => DeepSeekConfig;
	/** Re-authors the Fields of existing Topics matched by the Brief instead of keeping them. */
	forceRegenerateFields?: boolean;
	onProgress?: (message: string) => void;
	onWarning?: (message: string) => void;
};

/**
 * Authors the Content file from the Brief and the Sides cache. A new output
 * requires --alias and --name; an existing file keeps its header and supplied
 * flags must match it exactly. Existing Topics under the same Section number
 * and name keep their authored Fields unless forceRegenerateFields is set.
 * Every Topic's Side is re-derived from the cache on every run. Legacy
 * section-level `group:` keys and a missing legacy header are migrated on
 * rewrite. New Topics get all six Fields authored by the model. The file is
 * validated and written through a temp file and atomic rename after each
 * completed Topic, so a crash keeps every finished Topic and loses at most the
 * in-flight one. Sections and Topics the Brief does not detect are preserved.
 * Never opens the database.
 */
export async function parseTopics(input: ParseTopicsInput): Promise<ContentReport> {
	// Read the existing Content file and resolve the Tour header before the sides
	// cache or any model spend, so an invalid file or header is never overwritten.
	const existing = readExisting(input.outPath);
	const header = resolveContentHeader(input, existing);
	const sidesCache = readSidesCache(input.sidesPath);
	const storedSections = new Map(
		(existing?.sections ?? []).map((section) => [section.number, section])
	);

	const sections = await parseBriefPdf(readPdfFile(input.briefPath, 'Brief PDF'));
	if (sections.length === 0) {
		input.onWarning?.('No Sections were detected in the Brief.');
	}
	const forceRegenerateFields = input.forceRegenerateFields === true;

	const totalToProcess = sections.reduce((count, section) => {
		const stored = storedSections.get(section.number);
		return (
			count +
			section.topics.filter(
				(topic) => forceRegenerateFields || !findStoredTopic(stored, topic.name)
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
				const previous = findStoredTopic(stored, topic.name);
				const match = matchSide(sidesCache, section.number, topic.name);
				if (!match.matched) unmatched.push(`Section ${section.number} – ${topic.name}`);

				let fields: ContentTopic['fields'];
				if (previous && !forceRegenerateFields) {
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
				writeCompleted(input.outPath, header, sections, storedSections, completed);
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

	const output = serializeContent(header, sections, storedSections, completed, {
		onWarning: input.onWarning
	});

	if (crash) {
		const completedCount = [...completed.values()].reduce((count, topics) => count + topics.size, 0);
		// Preserve every completed Topic (and any existing content), but never
		// create a file when a first run finished nothing.
		if (completedCount > 0 || existing) writeFileAtomically(input.outPath, output.text);
		const missing = missingTopics(sections, completed);
		input.onWarning?.(
			`Crashed after ${completedCount} completed topics; ${missing.length} missing: ${missing.join('; ')}.`
		);
		throw crash.error;
	}

	writeFileAtomically(input.outPath, output.text);
	return contentReport(output.content);
}

/**
 * Reads the Sides cache, turning a missing file or a corrupt cache into a
 * prerequisite error that names the parse-sides step.
 */
function readSidesCache(path: string): SyllabusCache {
	let cache: SyllabusCache | null;
	try {
		cache = readSyllabusCache(path);
	} catch (error) {
		if (error instanceof ExtractionError) {
			throw new PipelinePrerequisiteError('parse-sides', error.message);
		}
		throw error;
	}
	if (cache === null) {
		throw new PipelinePrerequisiteError(
			'parse-sides',
			`The Sides cache was not found at ${path}.`
		);
	}
	return cache;
}

/**
 * Resolves the Tour header for this run. A new output requires both flags with
 * no defaults; an existing file keeps its stored (or legacy-defaulted) header
 * and any supplied flag must match it.
 */
function resolveContentHeader(
	input: Pick<ParseTopicsInput, 'alias' | 'name'>,
	existing: ContentFile | null
): ContentHeader {
	if (!existing) {
		if (input.alias === undefined || input.name === undefined) {
			const missing: string[] = [];
			if (input.alias === undefined) missing.push('--alias <alias>');
			if (input.name === undefined) missing.push('--name <name>');
			throw new ContentHeaderError(
				`A new Content file requires both --alias and --name; missing ${missing.join(' and ')}.`
			);
		}
		return validateContentHeader({ tour_alias: input.alias, name: input.name });
	}

	const supplied = validateContentHeader({
		tour_alias: input.alias ?? existing.tour_alias,
		name: input.name ?? existing.name
	});
	if (input.alias !== undefined && supplied.tour_alias !== existing.tour_alias) {
		throw new ContentHeaderError(
			`--alias "${input.alias}" does not match the existing Content file's tour_alias "${existing.tour_alias}".`
		);
	}
	if (input.name !== undefined && supplied.name !== existing.name) {
		throw new ContentHeaderError(
			`--name "${input.name}" does not match the existing Content file's name "${existing.name}".`
		);
	}
	return { tour_alias: existing.tour_alias, name: existing.name };
}

/** Writes the current merged Content file atomically after one completed Topic. */
function writeCompleted(
	outPath: string,
	header: ContentHeader,
	sections: ExtractedSection[],
	storedSections: Map<number, ContentSection>,
	completed: Map<number, Map<string, TopicEntry>>
): void {
	const { text } = serializeContent(header, sections, storedSections, completed);
	writeFileAtomically(outPath, text);
}
