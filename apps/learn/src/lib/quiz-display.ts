import type {
	QuizFeedbackChoiceReveal,
	QuizFeedbackReveal,
	QuizOptionView,
	QuizQuestionView,
	QuizReplyChoice
} from '@susanin/shared';

/** The correct/wrong state of one displayed Option or blank; null when not revealed. */
export type QuizDisplayFeedback = 'correct' | 'wrong' | null;

/** One Option as the run screen shows it: letter, chosen state and Feedback. */
export type QuizDisplayOption = {
	option: QuizOptionView;
	letter: string;
	chosen: boolean;
	feedback: QuizDisplayFeedback;
};

/** One Question's or Slot's visible Options, with the chosen text and overall Feedback. */
export type QuizDisplayOptionSet = {
	options: readonly QuizDisplayOption[];
	chosenText: string;
	feedback: QuizDisplayFeedback;
};

export type QuizDisplay = {
	/** The visible Options for one Question's Slot, or its Slot-less whole answer. */
	optionsFor(questionNumber: number, slot: number | null): readonly QuizOptionView[];
	/** The visible set, with letters, chosen state and Feedback resolved by Option id. */
	resolve(
		questionNumber: number,
		slot: number | null,
		choices: readonly QuizReplyChoice[],
		reveal: QuizFeedbackReveal | null
	): QuizDisplayOptionSet;
};

/** Slot positions and the whole answer never share a key for the same Question. */
function optionKey(questionNumber: number, slot: number | null): string {
	return `${questionNumber}:${slot === null ? 'whole' : slot}`;
}

/** Letters follow displayed order, never a stored Option position or id. */
function optionLetter(index: number): string {
	return String.fromCharCode(65 + index);
}

function revealFeedback(reveal: QuizFeedbackChoiceReveal | null): QuizDisplayFeedback {
	if (!reveal) return null;
	return reveal.correct ? 'correct' : 'wrong';
}

function optionFeedback(
	option: QuizOptionView,
	chosenOptionId: number | null,
	reveal: QuizFeedbackChoiceReveal | null
): QuizDisplayFeedback {
	if (!reveal) return null;
	if (chosenOptionId === option.id) return revealFeedback(reveal);
	if (!reveal.correct && reveal.correctOptionId === option.id) return 'correct';
	return null;
}

/**
 * Fixes the displayed Option order for one run entrance, keyed by Question
 * number and Slot position. Stored payload order is used for now; a
 * per-entrance shuffle only needs to change the order built here.
 */
export function createQuizDisplay(questions: readonly QuizQuestionView[]): QuizDisplay {
	const optionOrders = new Map<string, readonly QuizOptionView[]>();

	for (const question of questions) {
		if (question.slots.length === 0) {
			optionOrders.set(optionKey(question.number, null), [...question.options]);
			continue;
		}

		for (const slot of question.slots) {
			optionOrders.set(optionKey(question.number, slot.position), [...slot.options]);
		}
	}

	function optionsFor(questionNumber: number, slot: number | null): readonly QuizOptionView[] {
		return optionOrders.get(optionKey(questionNumber, slot)) ?? [];
	}

	function resolve(
		questionNumber: number,
		slot: number | null,
		choices: readonly QuizReplyChoice[],
		reveal: QuizFeedbackReveal | null
	): QuizDisplayOptionSet {
		const options = optionsFor(questionNumber, slot);
		const chosenOptionId = choices.find((choice) => choice.slot === slot)?.optionId ?? null;
		const choiceReveal = reveal?.choices.find((choice) => choice.slot === slot) ?? null;
		const chosenOption = options.find((option) => option.id === chosenOptionId) ?? null;

		return {
			options: options.map((option, index) => ({
				option,
				letter: optionLetter(index),
				chosen: option.id === chosenOptionId,
				feedback: optionFeedback(option, chosenOptionId, choiceReveal)
			})),
			chosenText: chosenOption?.text ?? '',
			feedback: revealFeedback(choiceReveal)
		};
	}

	return { optionsFor, resolve };
}
