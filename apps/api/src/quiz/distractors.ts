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

export type QuizDistractorReport = {
	/** Distractors written across the whole run. */
	generated: number;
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

/** One option set that still lacks Distractors, with the copy needed for prompting. */
type OptionSetPlan = {
	label: string;
	optionSet: QuizOptionSet;
	multiItem: boolean;
	isChoice: boolean;
};

/** A request to author the missing Distractors of one option set. */
export type DistractorRequest = {
	questionNumber: number;
	questionText: string;
	label: string;
	answer: string;
	existing: string[];
	missing: number;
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

	let generated = 0;
	let done = 0;
	for (const entry of planned) {
		for (const plan of entry.sets) {
			done += 1;
			input.onProgress?.(
				`[${done}/${totalSets}] Question ${entry.question.number} (${plan.label})`
			);
			const request = requestFor(entry.question, plan);
			const distractors = await authorDistractors(input.config, request);
			plan.optionSet.distractors.push(...distractors);
			generated += distractors.length;
		}
		// Flush only after the whole Question is complete: a failure mid-Question
		// keeps every earlier Question and loses at most this one.
		writeFileAtomically(input.filePath, serializeQuiz(input.quiz));
	}

	return {
		generated,
		questionsCompleted: planned.length,
		questionsSkipped: input.quiz.questions.length - planned.length
	};
}

/** Every option set of a Question, with the Question-level shorthand treated as Slot 1. */
function optionSets(question: QuizQuestion): OptionSetPlan[] {
	if (question.kind === 'shorthand') {
		return [
			{
				label: 'Slot 1',
				optionSet: { answer: question.answer, distractors: question.distractors },
				multiItem: false,
				isChoice: false
			}
		];
	}

	if (question.kind === 'slots') {
		return question.slots.map((slot) => ({
			label: `Slot ${slot.position}`,
			optionSet: slot,
			multiItem: false,
			isChoice: false
		}));
	}

	return [
		{
			label: 'choice',
			optionSet: question.choice,
			multiItem: question.choice.multiItem,
			isChoice: true
		}
	];
}

function requestFor(question: QuizQuestion, plan: OptionSetPlan): DistractorRequest {
	return {
		questionNumber: question.number,
		questionText: question.text,
		label: plan.label,
		answer: plan.optionSet.answer,
		existing: plan.optionSet.distractors,
		missing: DISTRACTORS_PER_SET - plan.optionSet.distractors.length,
		multiItem: plan.multiItem,
		isChoice: plan.isChoice
	};
}

/**
 * Authors one option set's missing Distractors with the content failure budget:
 * a malformed or unusable reply gets exactly one re-attempt, then crashes so the
 * Question is not written.
 */
export async function authorDistractors(
	config: DeepSeekConfig,
	request: DistractorRequest
): Promise<string[]> {
	const messages = distractorMessages(request);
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

/** The system and user messages requesting exactly the missing Distractors. */
export function distractorMessages(request: DistractorRequest): ChatMessage[] {
	return [
		{ role: 'system', content: distractorSystemPrompt(request) },
		{ role: 'user', content: distractorUserPrompt(request) }
	];
}

/**
 * The Distractor-authoring rules the Quiz format fixes: same units, format and
 * precision as the answer, plausible options with a natural spread, and no
 * duplicates, accidental correctness or absurd values. A choice carries an extra
 * form rule so multi_item lists stay lists and single values stay single.
 */
export function distractorSystemPrompt(request: DistractorRequest): string {
	const formRule = !request.isChoice
		? ''
		: request.multiItem
			? '\n- The correct answer is a multi-item list (multi_item: true). Every Distractor must stay a multi-item list in the same structure: drop one item or add one plausible but wrong item. Never collapse a Distractor to a single value.'
			: '\n- The correct answer is a single value (multi_item omitted or false). Every Distractor must be one comparable single value in the same units and precision; do not turn it into a list.';

	return `You write Distractors: the wrong Options beside the one correct answer in a multiple-choice quiz. Reply in English with only a json array of strings.

Rules:
- Write exactly the requested number of Distractors, no more and no fewer.
- Match the correct answer's units, format and precision so the answer cannot be guessed from style.
- Make every Distractor plausible and realistic for the Question, with a natural spread; never use an obviously absurd value or a throwaway option.
- No duplicates: never repeat the correct answer, an existing Distractor, or another generated Distractor; compare after trimming.
- Never write an Option that is accidentally correct or that could reasonably be accepted as correct.${formRule}`;
}

/** The user message naming the Question, the option set and the exact missing count. */
export function distractorUserPrompt(request: DistractorRequest): string {
	const existing =
		request.existing.length > 0
			? `Existing Distractors:\n${request.existing.map((value) => `- ${value}`).join('\n')}`
			: 'Existing Distractors: none.';
	const lines = [
		`Question ${request.questionNumber}: ${request.questionText}`,
		`Option set: ${request.label}`,
		`Correct answer: ${request.answer}`,
		existing
	];

	if (request.isChoice) {
		lines.push(
			request.multiItem
				? 'Answer form: multi-item list. Keep every Distractor a multi-item list; drop one item or add one plausible but wrong item.'
				: 'Answer form: single value. Keep every Distractor a single value in the same units and precision; do not use a list.'
		);
	}

	lines.push(
		"Match the answer's units, format and precision with a natural spread; no duplicates, accidentally correct values or absurd options."
	);

	const noun = request.missing === 1 ? 'Distractor' : 'Distractors';
	const item = request.missing === 1 ? 'string' : 'strings';
	lines.push(
		'',
		`Write exactly ${request.missing} missing ${noun}. Reply with only a json array of ${request.missing} ${item}.`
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
	const trimmed = content.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
	let raw: unknown;
	try {
		raw = JSON.parse(fenced ? fenced[1].trim() : trimmed);
	} catch {
		throw new ExtractionError('The model returned malformed JSON for Distractors.');
	}

	const values = Array.isArray(raw)
		? raw
		: raw && typeof raw === 'object' && Array.isArray((raw as { distractors?: unknown }).distractors)
			? (raw as { distractors: unknown[] }).distractors
			: null;
	if (!values) {
		throw new ExtractionError('The model reply was not a JSON array of Distractors.');
	}
	if (values.length !== request.missing) {
		throw new ExtractionError(
			`The model returned ${values.length} Distractors; exactly ${request.missing} were requested.`
		);
	}

	const answer = request.answer.trim();
	const seen = new Set(request.existing.map((value) => value.trim()));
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
