import { parse, YAMLParseError } from 'yaml';
import { z } from 'zod';
import { SIDES, type FieldKey, type Side } from '@susanin/shared';

/** One field answer: authored text, or marked not applicable, or still unwritten. */
export type ContentField = {
	text: string;
	notApplicable: boolean;
};

export type ContentTopic = {
	name: string;
	/** @deprecated Retained as an optional Content key; accepted values are unchanged. */
	side: Side | null;
	fields: Record<FieldKey, ContentField>;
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
 * The Milestone name used when existing Topic Fields move into Milestone storage
 * and when legacy single-card Content is persisted. Migration SQL backfills this
 * exact name; tests tie the SQL literal back to this constant.
 */
export const LEGACY_MILESTONE_NAME = 'Overview';

export const TOUR_ALIAS_MIN_LENGTH = 2;
export const TOUR_ALIAS_MAX_LENGTH = 64;
export const TOUR_NAME_MAX_LENGTH = 200;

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
 * explicit flag. An omitted key, a null entry, an empty mapping and empty text
 * all mean unwritten and applicable; only `notApplicable: true` hides a field.
 */
const fieldEntrySchema = z
	.strictObject({
		text: z.string().nullable().optional(),
		notApplicable: z.boolean().optional()
	})
	.nullable()
	.optional();

const fieldsSchema = z.strictObject({
	what: fieldEntrySchema,
	when: fieldEntrySchema,
	where: fieldEntrySchema,
	why: fieldEntrySchema,
	who: fieldEntrySchema,
	how: fieldEntrySchema
});

const topicSchema = z.strictObject({
	name: z.string().trim().min(1).max(200),
	side: z.enum(SIDES).nullable().optional(),
	fields: fieldsSchema.optional()
});

/** The Section-number bound shared by the Content file and validation. */
export const MAX_SECTION_NUMBER = 999;

const sectionSchema = z.strictObject({
	number: z.number().int().min(1).max(MAX_SECTION_NUMBER),
	name: z.string().trim().min(1).max(200),
	topics: z.array(topicSchema).max(500).optional()
});

const tourAliasSchema = z.string().refine(isValidTourAlias, {
	message: `must be ${TOUR_ALIAS_MIN_LENGTH}–${TOUR_ALIAS_MAX_LENGTH} characters of ASCII letters, digits or single internal hyphens, starting and ending alphanumeric`
});

const tourNameSchema = z.string().trim().min(1).max(TOUR_NAME_MAX_LENGTH);

const contentHeaderSchema = z.strictObject({
	tour_alias: tourAliasSchema,
	name: tourNameSchema
});

const contentFileSchema = z
	.strictObject({
		...contentHeaderSchema.shape,
		sections: z.array(sectionSchema)
	})
	.superRefine((file, ctx) => {
		const seen = new Set<number>();
		for (const [index, section] of file.sections.entries()) {
			if (seen.has(section.number)) {
				ctx.addIssue({
					code: 'custom',
					path: ['sections', index, 'number'],
					message: 'duplicate section number'
				});
			}
			seen.add(section.number);
		}
	});

/**
 * Parses and validates the single YAML content file. Topic position is its
 * array order; an omitted Side is null. Every topic leaves with all six fields
 * materialised so persist writes each one.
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

/** Validates the decoded YAML against the strict Content schema. */
function validateContent(raw: unknown): ContentFile {
	const result = contentFileSchema.safeParse(raw);
	if (!result.success) {
		throw new ContentFormatError(formatIssues(result.error));
	}

	return {
		tour_alias: result.data.tour_alias,
		name: result.data.name,
		sections: result.data.sections.map(toContentSection)
	};
}

/** Formats Zod issues as indented `path: message` lines. */
function formatIssues(error: z.ZodError): string {
	return error.issues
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

/** Normalises one validated topic, materialising all six fields. */
function toContentTopic(topic: z.infer<typeof topicSchema>): ContentTopic {
	return {
		name: topic.name,
		side: topic.side ?? null,
		fields: {
			what: toContentField(topic.fields?.what),
			when: toContentField(topic.fields?.when),
			where: toContentField(topic.fields?.where),
			why: toContentField(topic.fields?.why),
			who: toContentField(topic.fields?.who),
			how: toContentField(topic.fields?.how)
		}
	};
}

/** An omitted, null or empty entry means unwritten and applicable. */
function toContentField(entry: z.infer<typeof fieldEntrySchema>): ContentField {
	return { text: entry?.text ?? '', notApplicable: entry?.notApplicable ?? false };
}
