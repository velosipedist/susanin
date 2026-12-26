import { FIELD_KEYS } from '@susanin/shared';
import type { ContentFile } from './content';

/** The Section, Topic, Milestone and Field counts a persist report includes. */
export type ContentReport = {
	sectionCount: number;
	topicCount: number;
	milestoneCount: number;
	authoredFieldCount: number;
	notApplicableFieldCount: number;
	unwrittenFieldCount: number;
};

/** Counts the validated file's Sections, Topics, Milestones and Field states. */
export function contentReport(content: ContentFile): ContentReport {
	let topicCount = 0;
	let milestoneCount = 0;
	let authoredFieldCount = 0;
	let notApplicableFieldCount = 0;
	let unwrittenFieldCount = 0;

	for (const section of content.sections) {
		for (const topic of section.topics) {
			topicCount += 1;
			for (const milestone of topic.milestones) {
				milestoneCount += 1;
				for (const key of FIELD_KEYS) {
					const field = milestone.fields[key];
					if (field.notApplicable) notApplicableFieldCount += 1;
					else if (field.text.trim() !== '') authoredFieldCount += 1;
					else unwrittenFieldCount += 1;
				}
			}
		}
	}

	return {
		sectionCount: content.sections.length,
		topicCount,
		milestoneCount,
		authoredFieldCount,
		notApplicableFieldCount,
		unwrittenFieldCount
	};
}

/** The two report lines describing a persisted Content file. */
export function formatContentReport(report: ContentReport): string {
	return [
		`Persisted ${report.sectionCount} sections, ${report.topicCount} topics and ${report.milestoneCount} milestones.`,
		`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} marked not applicable, ${report.unwrittenFieldCount} unwritten.`
	].join('\n');
}

/** The validation CLI's success summary: Tour identity and content counts. */
export function formatValidationSummary(content: ContentFile): string {
	const report = contentReport(content);
	return [
		`Valid Content file: Tour "${content.name}" (${content.tour_alias})`,
		`Sections: ${report.sectionCount}, Topics: ${report.topicCount}, Milestones: ${report.milestoneCount}`,
		`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} not applicable, ${report.unwrittenFieldCount} unwritten`
	].join('\n');
}
