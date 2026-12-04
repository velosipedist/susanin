import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stringify } from 'yaml';
import { FIELD_KEYS } from '@susanin/shared';
import { parseContent, type ContentField, type ContentFile } from '../import/content';
import { parseBriefPdf } from './brief-pdf';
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
	onProgress?: (message: string) => void;
	onWarning?: (message: string) => void;
};

/**
 * Extraction's happy path: parse the Brief PDF, author the six Fields for every
 * detected Topic with one sequential DeepSeek call each, validate the result
 * against the import's schema, and write the content YAML. New Sections are left
 * unassigned and Sides unset — the Syllabus cache and merge semantics arrive in
 * later tickets. Never opens the database.
 */
export async function extractContent(input: ExtractInput): Promise<ExtractionReport> {
	const sections = await parseBriefPdf(readBrief(input.briefPath));
	if (sections.length === 0) {
		input.onWarning?.('No Sections were detected in the Brief.');
	}

	const totalTopics = sections.reduce((count, section) => count + section.topics.length, 0);
	const out: Array<Record<string, unknown>> = [];
	let done = 0;

	for (const section of sections) {
		if (section.topics.length === 0) {
			input.onWarning?.(`Section ${section.number} – ${section.name} has no detected Topics.`);
		}
		const topics: Array<Record<string, unknown>> = [];
		for (const topic of section.topics) {
			done += 1;
			input.onProgress?.(`[${done}/${totalTopics}] ${topic.name} (Section ${section.number})`);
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
		out.push({ number: section.number, name: section.name, topics });
	}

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
