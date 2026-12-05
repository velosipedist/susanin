import { FIELD_KEYS } from '@susanin/shared';
import type { ContentFile } from './import/content';

/** The Section, Topic and Field counts every content command reports. */
export type ContentReport = {
	sectionCount: number;
	topicCount: number;
	authoredFieldCount: number;
	notApplicableFieldCount: number;
	unwrittenFieldCount: number;
};

/** Counts the validated file's Sections, Topics and Field states. */
export function contentReport(content: ContentFile): ContentReport {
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

/** The past-tense verb a content command prefixes its report with. */
export type ContentReportVerb = 'Imported' | 'Extracted' | 'Parsed' | 'Persisted';

/** The two report lines every content command shares, prefixed by its verb. */
export function formatContentReport(report: ContentReport, verb: ContentReportVerb): string {
	return [
		`${verb} ${report.sectionCount} sections and ${report.topicCount} topics.`,
		`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} marked not applicable, ${report.unwrittenFieldCount} unwritten.`
	].join('\n');
}
