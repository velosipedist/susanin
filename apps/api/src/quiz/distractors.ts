import { writeFileAtomically } from '../atomic-file';
import {
	requestCompletion,
	type ChatMessage,
	type DeepSeekConfig
} from '../extract/deepseek';
import { ExtractionError } from '../extract/fields';
import {
	DISTRACTORS_PER_SET,
	serializeQuiz,
	type QuizFile,
	type QuizOptionSet,
	type QuizQuestion
} from './format';

/** Per-option-set content budget: one re-attempt after an unusable reply, then crash. */
const MAX_CONTENT_ATTEMPTS = 2;

/** The extra system rule that keeps a choice's Option form aligned with its answer. */
const MULTI_ITEM_SYSTEM_RULE =
	'- The correct answer is a multi-item list (multi_item: true). Every Distractor must stay a multi-item list in the same structure: drop one item or add one plausible but wrong item. Never collapse a Distractor to a single value.';
const SINGLE_VALUE_SYSTEM_RULE =
	'- The correct answer is a single value (multi_item omitted or false). Every Distractor must be one comparable single value in the same units and precision; do not turn it into a list.';

/** The user prompt's answer-form line for a choice, matched to its multi-item shape. */
const MULTI_ITEM_ANSWER_FORM =
	'Answer form: multi-item list. Keep every Distractor a multi-item list; drop one item or add one plausible but wrong item.';
const SINGLE_VALUE_ANSWER_FORM =
	'Answer form: single value. Keep every Distractor a single value in the same units and precision; do not use a list.';

export type QuizDistractorReport = {
	/** Distractors written across the whole run. */
	distractorsGenerated: number;
	/** Questions whose missing sets were all filled and flushed. */
	questionsCompleted: number;
	/** Questions that already had their full option sets. */
	questionsSkipped: number;
};

export type GenerateQuizDistractorsInput = {
	filePath: string;
	quiz: QuizFile;
	config: DeepSeekConfig;
	/** Progress for a single option set, so a long run names the Question. */
	onProgress?: (message: string) => void;
};

/**
 * One option set that still lacks Distractors. `optionSet` is the live object
 * inside the Quiz, so appending Distractors updates what gets serialized.
 */
type OptionSetPlan = {
	label: string;
	optionSet: QuizOptionSet;
};

/** A request to author the missing Distractors of one option set. */
export type DistractorRequest = {
	questionNumber: number;
	questionText: string;
	label: string;
	answer: string;
	existingDistractors: string[];
	missingCount: number;
	multiItem: boolean;
	isChoice: boolean;
};

/**
 * Fills every option set that has fewer than three Distractors, writing the
 * whole file through a temporary file and atomic rename after each completed
 * Question. Existing Distractors are kept verbatim, complete Questions cost no
 * model calls, and a failure leaves earlier Questions on disk while the
 * in-flight Question is not written. Never opens a database.
 */
export async function generateQuizDistractors(
	input: GenerateQuizDistractorsInput
): Promise<QuizDistractorReport> {
	const planned = input.quiz.questions
		.map((question) => ({
			question,
			sets: optionSets(question).filter(
				(plan) => plan.optionSet.distractors.length < DISTRACTORS_PER_SET
			)
		}))
		.filter((entry) => entry.sets.length > 0);
	const totalSets = planned.reduce((count, entry) => count + entry.sets.length, 0);

	let distractorsGenerated = 0;
	let setsDone = 0;
	for (const entry of planned) {
		for (const plan of entry.sets) {
			setsDone += 1;
			input.onProgress?.(
				`[${setsDone}/${totalSets}] Question ${entry.question.number} (${plan.label})`
			);
			const request = requestFor(entry.question, plan);
			const distractors = await authorDistractors(input.config, request);
			plan.optionSet.distractors.push(...distractors);
			distractorsGenerated += distractors.length;
		}
		// Flush only after the whole Question is complete: a failure mid-Question
		// keeps every earlier Question and loses at most this one.
		writeFileAtomically(input.filePath, serializeQuiz(input.quiz));
	}

	return {
		distractorsGenerated,
		questionsCompleted: planned.length,
		questionsSkipped: input.quiz.questions.length - planned.length
	};
}

/** Every option set of a Question, referencing the live set; shorthand is Slot 1. */
function optionSets(question: QuizQuestion): OptionSetPlan[] {
	if (question.kind === 'shorthand') {
		return [{ label: 'Slot 1', optionSet: question }];
	}

	if (question.kind === 'slots') {
		return question.slots.map((slot) => ({
			label: `Slot ${slot.position}`,
			optionSet: slot
		}));
	}

	return [{ label: 'choice', optionSet: question.choice }];
}

function requestFor(question: QuizQuestion, plan: OptionSetPlan): DistractorRequest {
	return {
		questionNumber: question.number,
		questionText: question.text,
		label: plan.label,
		answer: plan.optionSet.answer,
		existingDistractors: plan.optionSet.distractors,
		missingCount: DISTRACTORS_PER_SET - plan.optionSet.distractors.length,
		multiItem: question.kind === 'choice' && question.choice.multiItem,
		isChoice: question.kind === 'choice'
	};
}

/**
 * Authors one option set's missing Distractors with the content failure budget:
 * a malformed or unusable reply gets exactly one re-attempt, then crashes so the
 * Question is not written.
 */
async function authorDistractors(
	config: DeepSeekConfig,
	request: DistractorRequest
): Promise<string[]> {
	const messages: ChatMessage[] = [
		{ role: 'system', content: distractorSystemPrompt(request) },
		{ role: 'user', content: distractorUserPrompt(request) }
	];
	for (let attempt = 0; ; attempt += 1) {
		const content = await requestCompletion(config, messages);
		try {
			return parseDistractorReply(content, request);
		} catch (error) {
			if (!(error instanceof ExtractionError)) throw error;
			if (attempt === MAX_CONTENT_ATTEMPTS - 1) {
				throw new ExtractionError(`The model returned unusable Distractors: ${error.message}`);
			}
		}
	}
}

/**
 * The Distractor-authoring rules the Quiz format fixes: same units, format and
 * precision as the answer, plausible options with a natural spread, and no
 * duplicates, accidental correctness or absurd values. A choice carries an extra
 * form rule so multi_item lists stay lists and single values stay single.
 */
function distractorSystemPrompt(request: DistractorRequest): string {
	const lines = [
		'You write Distractors: the wrong Options beside the one correct answer in a multiple-choice quiz. Reply in English with only a json array of strings.',
		'',
		'Rules:',
		'- Write exactly the requested number of Distractors, no more and no fewer.',
		"- Match the correct answer's units, format and precision so the answer cannot be guessed from style.",
		'- Make every Distractor plausible and realistic for the Question, with a natural spread; never use an obviously absurd value or a throwaway option.',
		'- No duplicates: never repeat the correct answer, an existing Distractor, or another generated Distractor; compare after trimming.',
		'- Never write an Option that is accidentally correct or that could reasonably be accepted as correct.'
	];
	if (request.isChoice) {
		lines.push(request.multiItem ? MULTI_ITEM_SYSTEM_RULE : SINGLE_VALUE_SYSTEM_RULE);
	}
	return lines.join('\n');
}

/** The user message naming the Question, the option set and the exact missing count. */
function distractorUserPrompt(request: DistractorRequest): string {
	const existing =
		request.existingDistractors.length > 0
			? `Existing Distractors:\n${request.existingDistractors.map((value) => `- ${value}`).join('\n')}`
			: 'Existing Distractors: none.';
	const lines = [
		`Question ${request.questionNumber}: ${request.questionText}`,
		`Option set: ${request.label}`,
		`Correct answer: ${request.answer}`,
		existing
	];

	if (request.isChoice) {
		lines.push(request.multiItem ? MULTI_ITEM_ANSWER_FORM : SINGLE_VALUE_ANSWER_FORM);
	}

	lines.push(
		"Match the answer's units, format and precision with a natural spread; no duplicates, accidentally correct values or absurd options."
	);

	const noun = request.missingCount === 1 ? 'Distractor' : 'Distractors';
	const item = request.missingCount === 1 ? 'string' : 'strings';
	lines.push(
		'',
		`Write exactly ${request.missingCount} missing ${noun}. Reply with only a json array of ${request.missingCount} ${item}.`
	);
	return lines.join('\n');
}

/**
 * Parses and validates the model's reply: exactly the missing count of distinct,
 * non-empty strings that differ from the answer and every existing Distractor
 * after trimming.
 */
export function parseDistractorReply(
	content: string,
	request: DistractorRequest
): string[] {
	const values = distractorValues(parseReplyJson(content));
	if (!values) {
		throw new ExtractionError('The model reply was not a JSON array of Distractors.');
	}
	if (values.length !== request.missingCount) {
		throw new ExtractionError(
			`The model returned ${values.length} Distractors; exactly ${request.missingCount} were requested.`
		);
	}

	const answer = request.answer.trim();
	const seen = new Set(request.existingDistractors.map((value) => value.trim()));
	const distractors: string[] = [];
	for (const value of values) {
		if (typeof value !== 'string') {
			throw new ExtractionError('A Distractor was not a string.');
		}
		const text = value.trim();
		if (text === '') {
			throw new ExtractionError('A Distractor was empty after trimming.');
		}
		if (text === answer) {
			throw new ExtractionError(`Distractor "${text}" repeats the correct answer.`);
		}
		if (seen.has(text)) {
			throw new ExtractionError(`Duplicate Distractor "${text}".`);
		}
		seen.add(text);
		distractors.push(text);
	}
	return distractors;
}

/** Parses the reply as JSON, accepting an optional Markdown JSON fence around it. */
function parseReplyJson(content: string): unknown {
	const trimmed = content.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
	try {
		return JSON.parse(fenced ? fenced[1].trim() : trimmed);
	} catch {
		throw new ExtractionError('The model returned malformed JSON for Distractors.');
	}
}

/** The reply's array of values, or the `distractors` array of a wrapping object. */
function distractorValues(raw: unknown): unknown[] | null {
	if (Array.isArray(raw)) return raw;
	if (!raw || typeof raw !== 'object') return null;
	const values = (raw as { distractors?: unknown }).distractors;
	return Array.isArray(values) ? values : null;
}
