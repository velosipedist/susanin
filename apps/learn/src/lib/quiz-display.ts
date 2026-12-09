import type {
	QuizFeedbackChoiceReveal,
	QuizFeedbackReveal,
	QuizOptionView,
	QuizReplyChoice,
	QuizRunView
} from '@susanin/shared';

/** The Feedback colour of one displayed Option or blank, before any reveal. */
export type QuizDisplayFeedback = 'correct' | 'wrong' | null;

/** One Option as the run screen shows it: letter, chosen state and Feedback. */
export type QuizDisplayOption = {
	option: QuizOptionView;
	letter: string;
	chosen: boolean;
	feedback: QuizDisplayFeedback;
};

/** One Question or Slot's visible Options, chosen text and blank Feedback. */
export type QuizDisplayOptionSet = {
	options: QuizDisplayOption[];
	chosenText: string;
	feedback: QuizDisplayFeedback;
};

/** The run payload needed to fix one entrance's displayed Option sets. */
export type QuizDisplaySource = Pick<QuizRunView, 'questions'>;

export type QuizDisplay = {
	/** The visible Options for one Question's Slot, or its Slot-less whole answer. */
	optionsFor(questionNumber: number, slot: number | null): readonly QuizOptionView[];
	/** The visible set with letters and the current reply and reveal resolved by Option id. */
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

function optionFeedback(
	optionId: number,
	chosenOptionId: number | null,
	reveal: QuizFeedbackChoiceReveal | null
): QuizDisplayFeedback {
	if (!reveal) return null;
	if (chosenOptionId === optionId) return reveal.correct ? 'correct' : 'wrong';
	return !reveal.correct && reveal.correctOptionId === optionId ? 'correct' : null;
}

/**
 * Fixes the displayed Option order for one run entrance, keyed by Question
 * number and Slot position. Stored payload order is used for now; a
 * per-entrance shuffle only needs to change the order built here.
 */
export function createQuizDisplay(source: QuizDisplaySource): QuizDisplay {
	const orders = new Map<string, readonly QuizOptionView[]>();

	for (const question of source.questions) {
		if (question.slots.length === 0) {
			orders.set(optionKey(question.number, null), [...question.options]);
			continue;
		}

		for (const slot of question.slots) {
			orders.set(optionKey(question.number, slot.position), [...slot.options]);
		}
	}

	function optionsFor(questionNumber: number, slot: number | null): readonly QuizOptionView[] {
		return orders.get(optionKey(questionNumber, slot)) ?? [];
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
				feedback: optionFeedback(option.id, chosenOptionId, choiceReveal)
			})),
			chosenText: chosenOption?.text ?? '',
			feedback: choiceReveal ? (choiceReveal.correct ? 'correct' : 'wrong') : null
		};
	}

	return { optionsFor, resolve };
}
