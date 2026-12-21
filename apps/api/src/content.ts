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
	side: Side | null;
	fields: Record<FieldKey, ContentField>;
};

export type ContentSection = {
	number: number;
	name: string;
	topics: ContentTopic[];
};

export type ContentFile = {
	sections: ContentSection[];
};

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

/** The generic Section-number bound shared by the Content file, Brief and Syllabus parsers. */
export const MAX_SECTION_NUMBER = 999;

/**
 * Parses a Section number written in a Brief heading or Syllabus row, applying
 * the Content file's bound so every document accepts the same range. Returns
 * null for anything that is not an integer from 1 through MAX_SECTION_NUMBER.
 */
export function parseSectionNumber(token: string): number | null {
	const trimmed = token.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const number = Number(trimmed);
	return Number.isInteger(number) && number >= 1 && number <= MAX_SECTION_NUMBER ? number : null;
}

const sectionSchema = z.strictObject({
	number: z.number().int().min(1).max(MAX_SECTION_NUMBER),
	name: z.string().trim().min(1).max(200),
	topics: z.array(topicSchema).max(500).optional()
});

const contentFileSchema = z
	.strictObject({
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
 * array order; a Side is null when the Syllabus does not name the topic. Every
 * topic leaves with all six fields materialised so persist writes each one.
 */
export function parseContent(text: string): ContentFile {
	return validateContent(parseYaml(text));
}

/**
 * Reads an existing Content file for `tour:parse:topics`. Legacy files may
 * still carry section-level `group:` keys; those are dropped before strict
 * validation so rewriting the file removes them. Every other unknown key stays
 * an error.
 */
export function parseLegacyContent(text: string): ContentFile {
	return validateContent(stripLegacySectionGroups(parseYaml(text)));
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
		const lines = result.error.issues.map(
			(issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`
		);
		throw new ContentFormatError(lines.join('\n'));
	}

	return { sections: result.data.sections.map(toContentSection) };
}

/** Removes legacy section-level `group:` keys while leaving everything else intact. */
function stripLegacySectionGroups(raw: unknown): unknown {
	if (!isRecord(raw) || !Array.isArray(raw.sections)) return raw;
	return {
		...raw,
		sections: raw.sections.map((section) => {
			if (!isRecord(section) || !('group' in section)) return section;
			const { group: _legacyGroup, ...withoutGroup } = section;
			return withoutGroup;
		})
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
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
