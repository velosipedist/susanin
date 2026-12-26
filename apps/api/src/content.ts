import { parse, YAMLParseError } from 'yaml';
import { z } from 'zod';
import { SIDES, type FieldKey, type Side } from '@susanin/shared';

/** One field answer: authored text, or marked not applicable, or still unwritten. */
export type ContentField = {
	text: string;
	notApplicable: boolean;
};

/** One ordered Milestone of a Topic with all six Field answers materialised. */
export type ContentMilestone = {
	name: string;
	fields: Record<FieldKey, ContentField>;
};

/** One Topic of a Section with its ordered Milestones. */
export type ContentTopic = {
	name: string;
	/** @deprecated Retained as an optional Content key; accepted values are unchanged. */
	side: Side | null;
	milestones: ContentMilestone[];
};

export type ContentSection = {
	number: number;
	name: string;
	topics: ContentTopic[];
};

/** The Tour identity a Content file declares at its top level. */
export type ContentHeader = {
	tour_alias: string;
	name: string;
};

export type ContentFile = ContentHeader & {
	sections: ContentSection[];
};

/**
 * The Milestone name used when existing Topic Fields move into Milestone storage.
 * Migration SQL backfills this exact name; tests tie the SQL literal back to this
 * constant.
 */
export const LEGACY_MILESTONE_NAME = 'Overview';

export const TOUR_ALIAS_MIN_LENGTH = 2;
export const TOUR_ALIAS_MAX_LENGTH = 64;
export const TOUR_NAME_MAX_LENGTH = 200;
export const MILESTONE_NAME_MAX_LENGTH = 200;

const TOUR_ALIAS_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

/**
 * Case-sensitive Tour Alias rules: ASCII letters, digits and single internal
 * hyphens, 2–64 characters, starting and ending alphanumeric.
 */
export function isValidTourAlias(value: string): boolean {
	return (
		value.length >= TOUR_ALIAS_MIN_LENGTH &&
		value.length <= TOUR_ALIAS_MAX_LENGTH &&
		TOUR_ALIAS_PATTERN.test(value)
	);
}

/** The file is not valid content; nothing may be written when this is thrown. */
export class ContentFormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ContentFormatError';
	}
}

/**
 * A field entry distinguishes unwritten text from Marked not applicable with an
 * explicit flag. A null entry, an empty mapping and empty text all mean unwritten
 * and applicable; only `notApplicable: true` hides a field. The entry itself is
 * required, so a missing Field key is an error.
 */
const fieldEntrySchema = z
	.object({
		text: z.string().nullable().optional(),
		notApplicable: z.boolean().optional()
	})
	.nullable();

const fieldsSchema = z.object({
	what: fieldEntrySchema,
	when: fieldEntrySchema,
	where: fieldEntrySchema,
	why: fieldEntrySchema,
	who: fieldEntrySchema,
	how: fieldEntrySchema
});

const milestoneSchema = z.object({
	name: z.string().trim().min(1).max(MILESTONE_NAME_MAX_LENGTH),
	fields: fieldsSchema
});

const topicSchema = z.object({
	name: z.string().trim().min(1).max(200),
	side: z.enum(SIDES).nullable().optional(),
	milestones: z.array(milestoneSchema).min(1)
});

/** The highest Section number accepted in a Content file. */
export const MAX_SECTION_NUMBER = 999;

const sectionSchema = z.object({
	number: z.number().int().min(1).max(MAX_SECTION_NUMBER),
	name: z.string().trim().min(1).max(200),
	topics: z.array(topicSchema).max(500).optional()
});

const tourAliasSchema = z.string().refine(isValidTourAlias, {
	message: `must be ${TOUR_ALIAS_MIN_LENGTH}–${TOUR_ALIAS_MAX_LENGTH} characters of ASCII letters, digits or single internal hyphens, starting and ending alphanumeric`
});

const tourNameSchema = z.string().trim().min(1).max(TOUR_NAME_MAX_LENGTH);

const contentHeaderSchema = z.object({
	tour_alias: tourAliasSchema,
	name: tourNameSchema
});

const contentFileSchema = z.object({
	...contentHeaderSchema.shape,
	sections: z.array(sectionSchema)
});

type ValidationIssue = {
	path: readonly PropertyKey[];
	message: string;
};

/**
 * Parses and validates the single YAML content file. Topic and Milestone
 * position is array order; an omitted Side is null. Every Milestone leaves with
 * all six Fields materialised so persist writes each one. Superset keys are
 * ignored at every object level, and every invalid path is reported in one pass.
 */
export function parseContent(text: string): ContentFile {
	return validateContent(parseYaml(text));
}

/** Decodes YAML syntax errors into the Content format error type. */
function parseYaml(text: string): unknown {
	try {
		return parse(text);
	} catch (error) {
		if (error instanceof YAMLParseError) {
			const line = error.linePos?.[0]?.line;
			throw new ContentFormatError(
				`YAML syntax error${line ? ` at line ${line}` : ''}: ${error.message}`
			);
		}
		throw error;
	}
}

/** Validates already-decoded Content YAML against the Content schema. */
export function validateContent(raw: unknown): ContentFile {
	const result = contentFileSchema.safeParse(raw);
	const issues: ValidationIssue[] = result.success
		? []
		: result.error.issues.map((issue) => ({ path: issue.path, message: issue.message }));
	issues.push(...duplicateSectionIssues(raw));

	if (!result.success || issues.length > 0) {
		throw new ContentFormatError(formatIssues(issues));
	}

	return {
		tour_alias: result.data.tour_alias,
		name: result.data.name,
		sections: result.data.sections.map(toContentSection)
	};
}

/** Reports every repeated Section number, independent of other validation errors. */
function duplicateSectionIssues(raw: unknown): ValidationIssue[] {
	if (!isRecord(raw) || !Array.isArray(raw.sections)) return [];

	const seen = new Set<number>();
	const issues: ValidationIssue[] = [];
	for (const [index, section] of raw.sections.entries()) {
		if (!isRecord(section) || typeof section.number !== 'number') continue;
		if (seen.has(section.number)) {
			issues.push({
				path: ['sections', index, 'number'],
				message: 'duplicate section number'
			});
		}
		seen.add(section.number);
	}
	return issues;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Formats validation issues as indented `path: message` lines. */
function formatIssues(issues: readonly ValidationIssue[]): string {
	return issues
		.map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
		.join('\n');
}

/** Normalises one validated section. */
function toContentSection(section: z.infer<typeof sectionSchema>): ContentSection {
	return {
		number: section.number,
		name: section.name,
		topics: (section.topics ?? []).map(toContentTopic)
	};
}

/** Normalises one validated topic. */
function toContentTopic(topic: z.infer<typeof topicSchema>): ContentTopic {
	return {
		name: topic.name,
		side: topic.side ?? null,
		milestones: topic.milestones.map(toContentMilestone)
	};
}

/** Normalises one validated Milestone, materialising all six Fields. */
function toContentMilestone(milestone: z.infer<typeof milestoneSchema>): ContentMilestone {
	return {
		name: milestone.name,
		fields: {
			what: toContentField(milestone.fields.what),
			when: toContentField(milestone.fields.when),
			where: toContentField(milestone.fields.where),
			why: toContentField(milestone.fields.why),
			who: toContentField(milestone.fields.who),
			how: toContentField(milestone.fields.how)
		}
	};
}

/** A null or empty entry means unwritten and applicable. */
function toContentField(entry: z.infer<typeof fieldEntrySchema>): ContentField {
	return { text: entry?.text ?? '', notApplicable: entry?.notApplicable ?? false };
}
