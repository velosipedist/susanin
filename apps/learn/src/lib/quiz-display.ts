import {
	focusedSlotPosition,
	type QuizFeedbackChoiceReveal,
	type QuizFeedbackReveal,
	type QuizOptionView,
	type QuizQuestionShape,
	type QuizQuestionView,
	type QuizReplyChoice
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

/**
 * The replies after choosing one Option. The choice replaces the reply for the
 * Slot whose Options the panel shows — the focused Slot, or the first Slot when
 * none is focused — so a returning learner can change a filled blank at once.
 * A Slot-less Question replaces its single whole-answer choice instead.
 */
export function applyOptionChoice(
	question: QuizQuestionShape,
	choices: readonly QuizReplyChoice[],
	focused: number | null,
	optionId: number
): QuizReplyChoice[] {
	const slot = focusedSlotPosition(question, focused);
	return [...choices.filter((choice) => choice.slot !== slot), { slot, optionId }];
}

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

/** Uniform Fisher–Yates permutation of one stored Option set. */
function shuffleOptions(
	options: readonly QuizOptionView[],
	random: () => number
): QuizOptionView[] {
	const shuffled = [...options];

	for (let index = shuffled.length - 1; index > 0; index -= 1) {
		const swapIndex = Math.floor(random() * (index + 1));
		const current = shuffled[index];
		shuffled[index] = shuffled[swapIndex];
		shuffled[swapIndex] = current;
	}

	return shuffled;
}

/**
 * Fixes the displayed Option order for one run entrance, keyed by Question
 * number and Slot position. Every whole answer and every Slot is shuffled
 * independently; the injected random source makes the permutation testable.
 * Stored payload order is never mutated.
 */
export function createQuizDisplay(
	questions: readonly QuizQuestionView[],
	random: () => number = Math.random
): QuizDisplay {
	const optionOrders = new Map<string, readonly QuizOptionView[]>();

	function setShuffledOptions(
		questionNumber: number,
		slot: number | null,
		options: readonly QuizOptionView[]
	): void {
		optionOrders.set(optionKey(questionNumber, slot), shuffleOptions(options, random));
	}

	for (const question of questions) {
		if (question.slots.length === 0) {
			setShuffledOptions(question.number, null, question.options);
			continue;
		}

		for (const slot of question.slots) {
			setShuffledOptions(question.number, slot.position, slot.options);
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
