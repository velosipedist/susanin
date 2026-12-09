import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuizFeedbackReveal, QuizOptionView, QuizQuestionView } from '@susanin/shared';
import { createQuizDisplay } from '../src/lib/quiz-display.ts';

function option(id: number, text: string): QuizOptionView {
	return { id, text };
}

/** A deterministic stand-in for Math.random that consumes the given values in order. */
function sequence(...values: number[]): () => number {
	let index = 0;
	return () => values[index++] ?? 0;
}

function optionIds(displayed: readonly QuizOptionView[]): number[] {
	return displayed.map((candidate) => candidate.id);
}

const wholeQuestion: QuizQuestionView = {
	number: 7,
	text: 'Which year did the bridge open?',
	slots: [],
	options: [option(71, '1898'), option(72, '1899'), option(73, '1901'), option(74, '1902')]
};

const slottedQuestion: QuizQuestionView = {
	number: 3,
	text: 'The {1} bridge opened in {2}.',
	slots: [
		{
			position: 1,
			options: [option(31, 'Harbour'), option(32, 'Valley'), option(33, 'Ridge'), option(34, 'Garden')]
		},
		{
			position: 2,
			options: [option(41, '1898'), option(42, '1899'), option(43, '1901'), option(44, '1902')]
		}
	],
	options: []
};

const questions = [wholeQuestion, slottedQuestion];

test('every Option set is shuffled into a permutation of the stored Options', () => {
	const display = createQuizDisplay(
		questions,
		sequence(0.2, 0.7, 0.4, 0.9, 0.1, 0.6, 0.3, 0.8, 0.5)
	);

	const sets = [
		{ stored: [71, 72, 73, 74], displayed: display.optionsFor(7, null) },
		{ stored: [31, 32, 33, 34], displayed: display.optionsFor(3, 1) },
		{ stored: [41, 42, 43, 44], displayed: display.optionsFor(3, 2) }
	];

	for (const { stored, displayed } of sets) {
		assert.equal(displayed.length, stored.length);
		assert.deepEqual(
			optionIds(displayed).toSorted((left, right) => left - right),
			stored
		);
		assert.equal(new Set(optionIds(displayed)).size, stored.length);
	}
});

test('a fixed random source produces the expected permutation', () => {
	const display = createQuizDisplay(
		questions,
		sequence(0.75, 0.5, 0.25, 0, 0, 0, 0.999, 0.999, 0.999)
	);

	assert.deepEqual(optionIds(display.optionsFor(7, null)), [73, 71, 72, 74]);
	assert.deepEqual(optionIds(display.optionsFor(3, 1)), [32, 33, 34, 31]);
	assert.deepEqual(optionIds(display.optionsFor(3, 2)), [41, 42, 43, 44]);
});

test('whole-answer Options and each Slot are shuffled independently', () => {
	const display = createQuizDisplay(
		questions,
		sequence(0, 0, 0, 0.5, 0.5, 0.5, 0.999, 0.999, 0.999)
	);

	assert.deepEqual(optionIds(display.optionsFor(7, null)), [72, 73, 74, 71]);
	assert.deepEqual(optionIds(display.optionsFor(3, 1)), [31, 34, 32, 33]);
	assert.deepEqual(optionIds(display.optionsFor(3, 2)), [41, 42, 43, 44]);
});

test('the same Question and Slot keep one order within a display session', () => {
	const display = createQuizDisplay(
		questions,
		sequence(0.75, 0.5, 0.25, 0, 0, 0, 0.999, 0.999, 0.999)
	);

	const first = display.resolve(7, null, [], null);
	const second = display.resolve(7, null, [{ slot: null, optionId: 73 }], {
		correct: true,
		choices: [{ slot: null, correct: true, correctOptionId: null }]
	});

	assert.deepEqual(optionIds(second.options.map((displayed) => displayed.option)), [
		73, 71, 72, 74
	]);
	assert.deepEqual(
		second.options.map((displayed) => displayed.letter),
		first.options.map((displayed) => displayed.letter)
	);
	assert.deepEqual(optionIds(display.optionsFor(7, null)), [73, 71, 72, 74]);
	assert.deepEqual(display.optionsFor(3, null), []);
	assert.deepEqual(display.optionsFor(7, 1), []);
});

test('a new display session can produce a different order without mutating the payload', () => {
	const stored = JSON.stringify(questions);

	const first = createQuizDisplay(questions, () => 0);
	const second = createQuizDisplay(questions, () => 0.999999);

	assert.deepEqual(optionIds(first.optionsFor(7, null)), [72, 73, 74, 71]);
	assert.deepEqual(optionIds(second.optionsFor(7, null)), [71, 72, 73, 74]);

	first.resolve(7, null, [{ slot: null, optionId: 71 }], null);
	second.resolve(3, 1, [{ slot: 1, optionId: 32 }], null);

	assert.equal(JSON.stringify(questions), stored);
});

test('A–D labels follow the displayed index, not the stored Option position', () => {
	const display = createQuizDisplay(questions, () => 0);

	const whole = display.resolve(7, null, [], null);

	assert.deepEqual(optionIds(whole.options.map((displayed) => displayed.option)), [
		72, 73, 74, 71
	]);
	assert.deepEqual(
		whole.options.map((displayed) => displayed.letter),
		['A', 'B', 'C', 'D']
	);
	assert.deepEqual(
		display
			.resolve(3, 1, [], null)
			.options.map((displayed) => displayed.letter),
		['A', 'B', 'C', 'D']
	);
});

test('resumed replies resolve chosen text by Option id in every shuffled Slot shape', () => {
	const display = createQuizDisplay(
		questions,
		sequence(0, 0, 0, 0, 0, 0, 0.999, 0.999, 0.999)
	);

	const whole = display.resolve(7, null, [{ slot: null, optionId: 73 }], null);
	assert.deepEqual(optionIds(whole.options.map((displayed) => displayed.option)), [
		72, 73, 74, 71
	]);
	assert.equal(whole.chosenText, '1901');
	assert.deepEqual(
		whole.options.map((displayed) => displayed.chosen),
		[false, true, false, false]
	);

	const slotChoices = [
		{ slot: 1, optionId: 33 },
		{ slot: 2, optionId: 41 }
	];
	const firstSlot = display.resolve(3, 1, slotChoices, null);
	assert.equal(firstSlot.chosenText, 'Ridge');
	assert.deepEqual(
		firstSlot.options.map((displayed) => displayed.chosen),
		[false, true, false, false]
	);

	const secondSlot = display.resolve(3, 2, slotChoices, null);
	assert.equal(secondSlot.chosenText, '1898');
	assert.deepEqual(
		secondSlot.options.map((displayed) => displayed.chosen),
		[true, false, false, false]
	);
});

test('Feedback marks a chosen correct Option as correct after reordering', () => {
	const display = createQuizDisplay(questions, () => 0);
	const choices = [{ slot: null, optionId: 73 }];
	const reveal: QuizFeedbackReveal = {
		correct: true,
		choices: [{ slot: null, correct: true, correctOptionId: null }]
	};

	const set = display.resolve(7, null, choices, reveal);

	assert.deepEqual(optionIds(set.options.map((displayed) => displayed.option)), [
		72, 73, 74, 71
	]);
	assert.equal(set.chosenText, '1901');
	assert.equal(set.feedback, 'correct');
	assert.deepEqual(
		set.options.map((displayed) => displayed.feedback),
		[null, 'correct', null, null]
	);
});

test('Feedback resolves a chosen wrong Option and the revealed correct Option by id', () => {
	const display = createQuizDisplay(
		questions,
		sequence(0, 0, 0, 0.999, 0.999, 0.999, 0, 0, 0)
	);

	const wholeChoices = [{ slot: null, optionId: 71 }];
	const wholeReveal: QuizFeedbackReveal = {
		correct: false,
		choices: [{ slot: null, correct: false, correctOptionId: 73 }]
	};

	const whole = display.resolve(7, null, wholeChoices, wholeReveal);
	assert.deepEqual(optionIds(whole.options.map((displayed) => displayed.option)), [
		72, 73, 74, 71
	]);
	assert.equal(whole.chosenText, '1898');
	assert.equal(whole.feedback, 'wrong');
	assert.deepEqual(
		whole.options.map((displayed) => displayed.feedback),
		[null, 'correct', null, 'wrong']
	);

	const slotChoices = [
		{ slot: 1, optionId: 32 },
		{ slot: 2, optionId: 44 }
	];
	const slotReveal: QuizFeedbackReveal = {
		correct: false,
		choices: [
			{ slot: 1, correct: true, correctOptionId: null },
			{ slot: 2, correct: false, correctOptionId: 43 }
		]
	};

	const firstSlot = display.resolve(3, 1, slotChoices, slotReveal);
	assert.equal(firstSlot.chosenText, 'Valley');
	assert.equal(firstSlot.feedback, 'correct');
	assert.deepEqual(
		firstSlot.options.map((displayed) => displayed.feedback),
		[null, 'correct', null, null]
	);

	const secondSlot = display.resolve(3, 2, slotChoices, slotReveal);
	assert.deepEqual(optionIds(secondSlot.options.map((displayed) => displayed.option)), [
		42, 43, 44, 41
	]);
	assert.equal(secondSlot.chosenText, '1902');
	assert.equal(secondSlot.feedback, 'wrong');
	assert.deepEqual(
		secondSlot.options.map((displayed) => displayed.feedback),
		[null, 'correct', 'wrong', null]
	);
});
