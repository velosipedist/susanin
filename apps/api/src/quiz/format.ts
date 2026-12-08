import { readFileSync } from 'node:fs';
import { parse, stringify, YAMLParseError } from 'yaml';
import { z } from 'zod';

/** The four Options a playable Slot or Slot-less Question offers. */
export const OPTIONS_PER_SET = 4;

/** Three wrong Options beside the one correct answer. */
export const DISTRACTORS_PER_SET = OPTIONS_PER_SET - 1;

/** One correct answer and the wrong Options authored next to it. */
export type QuizOptionSet = {
	answer: string;
	distractors: string[];
};

/** One Slot: the marker `{position}` in the text answers this option set. */
export type QuizSlotContent = QuizOptionSet & {
	position: number;
};

/** A Question with one unmarked Slot: the `answer` shorthand. */
export type QuizShorthandQuestion = {
	kind: 'shorthand';
	number: number;
	text: string;
	answer: string;
	distractors: string[];
};

export type QuizSlotsQuestion = {
	kind: 'slots';
	number: number;
	text: string;
	slots: QuizSlotContent[];
};

export type QuizChoiceQuestion = {
	kind: 'choice';
	number: number;
	text: string;
	choice: QuizOptionSet & { multiItem: boolean };
};

export type QuizQuestion = QuizShorthandQuestion | QuizSlotsQuestion | QuizChoiceQuestion;

/** One validated Quiz YAML file; Questions are normalised into number order. */
export type QuizFile = {
	code: string;
	name: string;
	questions: QuizQuestion[];
};

/** The file is not valid Quiz content; nothing may be written when this is thrown. */
export class QuizFormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'QuizFormatError';
	}
}

const quizCodeSchema = z
	.string()
	.min(2)
	.max(64)
	.regex(
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/,
		'must be lowercase ASCII letters, digits and single hyphens, starting and ending alphanumeric'
	);

const nonEmptyText = z.string().trim().min(1);
const distractorList = z.array(nonEmptyText);

const slotSchema = z.strictObject({
	answer: nonEmptyText,
	distractors: distractorList.optional()
});

const choiceSchema = z.strictObject({
	answer: nonEmptyText,
	distractors: distractorList.optional(),
	multi_item: z.boolean().optional()
});

const questionSchema = z.strictObject({
	number: z.number().int().positive(),
	text: nonEmptyText,
	answer: nonEmptyText.optional(),
	slots: z.array(slotSchema).min(1).optional(),
	choice: choiceSchema.optional(),
	distractors: distractorList.optional()
});

type RawQuestion = z.infer<typeof questionSchema>;

const quizFileSchema = z
	.strictObject({
		quiz_code: quizCodeSchema,
		name: nonEmptyText,
		questions: z.array(questionSchema).min(1)
	})
	.superRefine((file, ctx) => {
		const seen = new Set<number>();
		for (const [index, question] of file.questions.entries()) {
			if (seen.has(question.number)) {
				ctx.addIssue({
					code: 'custom',
					path: ['questions', index, 'number'],
					message: 'duplicate question number'
				});
			}
			seen.add(question.number);
			validateQuestionShape(question, index, ctx);
		}
	});

/**
 * Parses and validates one Quiz YAML file. Every unknown key, empty value,
 * duplicate number and marker mismatch is refused with its path; a missing
 * Distractor set is accepted here because generation fills it before persist.
 */
export function parseQuiz(text: string): QuizFile {
	let raw: unknown;
	try {
		raw = parse(text);
	} catch (error) {
		if (error instanceof YAMLParseError) {
			const line = error.linePos?.[0]?.line;
			throw new QuizFormatError(
				`YAML syntax error${line ? ` at line ${line}` : ''}: ${error.message}`
			);
		}
		throw error;
	}

	const result = quizFileSchema.safeParse(raw);
	if (!result.success) {
		const lines = result.error.issues.flatMap((issue) => {
			if (issue.code === 'unrecognized_keys') {
				return issue.keys.map(
					(key) => `  ${[...issue.path, key].join('.')}: Unrecognized key: "${key}"`
				);
			}
			return [`  ${issue.path.join('.') || '(root)'}: ${issue.message}`];
		});
		throw new QuizFormatError(lines.join('\n'));
	}

	return {
		code: result.data.quiz_code,
		name: result.data.name,
		questions: result.data.questions
			.map(toQuizQuestion)
			.sort((left, right) => left.number - right.number)
	};
}

/**
 * Serialises one validated Quiz back to YAML: Questions in number order with
 * their current option sets. An option set with no Distractors yet omits the
 * key, exactly like the generated-later form the parser accepts.
 */
export function serializeQuiz(quiz: QuizFile): string {
	return stringify({
		quiz_code: quiz.code,
		name: quiz.name,
		questions: quiz.questions.map(serializeQuestion)
	});
}

function serializeQuestion(question: QuizQuestion): Record<string, unknown> {
	if (question.kind === 'shorthand') {
		return {
			number: question.number,
			text: question.text,
			answer: question.answer,
			...distractorEntry(question.distractors)
		};
	}

	if (question.kind === 'slots') {
		return {
			number: question.number,
			text: question.text,
			slots: question.slots.map((slot) => ({
				answer: slot.answer,
				...distractorEntry(slot.distractors)
			}))
		};
	}

	return {
		number: question.number,
		text: question.text,
		choice: {
			...(question.choice.multiItem ? { multi_item: true } : {}),
			answer: question.choice.answer,
			...distractorEntry(question.choice.distractors)
		}
	};
}

/** Distractors are written only once they exist; a missing key means still to generate. */
function distractorEntry(distractors: string[]): { distractors?: string[] } {
	return distractors.length > 0 ? { distractors: [...distractors] } : {};
}

export type QuizFileLoadResult =
	| { status: 'loaded'; quiz: QuizFile }
	| { status: 'missing' }
	| { status: 'invalid'; error: QuizFormatError };

/** Reads a Quiz file once; a missing or invalid file is a status, not a throw. */
export function readQuizFile(filePath: string): QuizFileLoadResult {
	let text: string;
	try {
		text = readFileSync(filePath, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
		throw error;
	}

	try {
		return { status: 'loaded', quiz: parseQuiz(text) };
	} catch (error) {
		if (error instanceof QuizFormatError) return { status: 'invalid', error };
		throw error;
	}
}

/** Enforces exactly one Question form and the matching marker and distractor shape. */
function validateQuestionShape(question: RawQuestion, index: number, ctx: z.RefinementCtx): void {
	const forms = [
		question.answer === undefined ? null : 'answer',
		question.slots === undefined ? null : 'slots',
		question.choice === undefined ? null : 'choice'
	].filter((form): form is string => form !== null);

	if (forms.length !== 1) {
		ctx.addIssue({
			code: 'custom',
			path: ['questions', index],
			message:
				forms.length === 0
					? 'exactly one of answer, slots or choice is required'
					: `exactly one of answer, slots or choice is allowed, got ${forms.join(' and ')}`
		});
		return;
	}

	const reportOptionSet = (
		answer: string,
		distractors: readonly string[] | undefined,
		path: (string | number)[]
	) => {
		const values = distractors ?? [];
		for (const [optionIndex, value] of values.entries()) {
			if (value === answer) {
				ctx.addIssue({
					code: 'custom',
					path: [...path, optionIndex],
					message: 'Distractor must differ from the correct answer'
				});
			}
			if (values.indexOf(value) !== optionIndex) {
				ctx.addIssue({
					code: 'custom',
					path: [...path, optionIndex],
					message: 'duplicate Distractor'
				});
			}
		}
	};

	if (question.answer !== undefined) {
		reportOptionSet(question.answer, question.distractors, ['questions', index, 'distractors']);
		rejectMarkers(question.text, ['questions', index, 'text'], ctx);
		return;
	}

	if (question.slots !== undefined) {
		if (question.distractors !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['questions', index, 'distractors'],
				message: 'a multi-Slot Question holds its Distractors on each Slot'
			});
		}
		validateMarkers(question.text, question.slots.length, index, ctx);
		for (const [slotIndex, slot] of question.slots.entries()) {
			reportOptionSet(slot.answer, slot.distractors, [
				'questions',
				index,
				'slots',
				slotIndex,
				'distractors'
			]);
		}
		return;
	}

	if (question.choice) {
		if (question.distractors !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['questions', index, 'distractors'],
				message: 'a choice holds its Distractors inside the choice'
			});
		}
		reportOptionSet(question.choice.answer, question.choice.distractors, [
			'questions',
			index,
			'choice',
			'distractors'
		]);
		rejectMarkers(question.text, ['questions', index, 'text'], ctx);
	}
}

/** A shorthand or choice text is Slot-less, so no marker may appear. */
function rejectMarkers(text: string, path: (string | number)[], ctx: z.RefinementCtx): void {
	if (markersIn(text).length > 0) {
		ctx.addIssue({
			code: 'custom',
			path,
			message: 'a Slot-less Question text must contain no {n} markers'
		});
	}
}

/** A slotted text carries every marker 1..N exactly once and nothing else. */
function validateMarkers(
	text: string,
	slotCount: number,
	index: number,
	ctx: z.RefinementCtx
): void {
	const markers = markersIn(text);
	const uniqueMarkers = new Set(markers);
	const valid =
		markers.length === slotCount &&
		uniqueMarkers.size === slotCount &&
		markers.every((marker) => marker >= 1 && marker <= slotCount);
	if (!valid) {
		ctx.addIssue({
			code: 'custom',
			path: ['questions', index, 'text'],
			message: `text must contain every marker {1}…{${slotCount}} exactly once`
		});
	}
}

/** Every `{n}` marker in order; `{}` and `{x}` are ordinary text. */
export function markersIn(text: string): number[] {
	return [...text.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1]));
}

/** Normalises one validated Question into its discriminated form. */
function toQuizQuestion(question: RawQuestion): QuizQuestion {
	if (question.answer !== undefined) {
		return {
			kind: 'shorthand',
			number: question.number,
			text: question.text,
			answer: question.answer,
			distractors: question.distractors ?? []
		};
	}

	if (question.slots !== undefined) {
		return {
			kind: 'slots',
			number: question.number,
			text: question.text,
			slots: question.slots.map((slot, index) => ({
				position: index + 1,
				answer: slot.answer,
				distractors: slot.distractors ?? []
			}))
		};
	}

	if (!question.choice) {
		throw new Error('validated Question has no answer form');
	}

	return {
		kind: 'choice',
		number: question.number,
		text: question.text,
		choice: {
			answer: question.choice.answer,
			distractors: question.choice.distractors ?? [],
			multiItem: question.choice.multi_item ?? false
		}
	};
}

/** A Question that cannot be played: one option set is not a full set of four. */
export type QuizPlayabilityIssue = {
	path: string;
	message: string;
};

/**
 * Checks that every Slot and every Slot-less `choice` has exactly three
 * Distractors. The parser accepts a generated-later file; persist refuses it.
 */
export function quizPlayabilityIssues(quiz: QuizFile): QuizPlayabilityIssue[] {
	const issues: QuizPlayabilityIssue[] = [];

	for (const [index, question] of quiz.questions.entries()) {
		if (question.kind === 'shorthand') {
			reportDistractorCount(
				question.distractors,
				`questions[${index}].distractors`,
				`Question ${question.number} (Slot 1)`,
				issues
			);
		} else if (question.kind === 'choice') {
			reportDistractorCount(
				question.choice.distractors,
				`questions[${index}].choice.distractors`,
				`Question ${question.number} (choice)`,
				issues
			);
		} else {
			for (const slot of question.slots) {
				reportDistractorCount(
					slot.distractors,
					`questions[${index}].slots[${slot.position - 1}].distractors`,
					`Question ${question.number} (Slot ${slot.position})`,
					issues
				);
			}
		}
	}

	return issues;
}

function reportDistractorCount(
	distractors: readonly string[],
	path: string,
	label: string,
	issues: QuizPlayabilityIssue[]
): void {
	if (distractors.length === DISTRACTORS_PER_SET) return;
	issues.push({
		path,
		message: `${label}: exactly three Distractors are required, found ${distractors.length}`
	});
}
