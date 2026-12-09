import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
	QuizFeedbackReveal,
	QuizOptionView,
	QuizQuestionView,
	QuizRunView
} from '@susanin/shared';
import { createQuizDisplay } from '../src/lib/quiz-display.ts';

function option(id: number, text: string): QuizOptionView {
	return { id, text };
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

function runWithReplies(replies: QuizRunView['replies']): QuizRunView {
	return {
		code: 'demo',
		name: 'Demo',
		status: 'incomplete',
		answered: 0,
		total: questions.length,
		questions,
		replies
	};
}

test('a Slot-less Question displays its stored Options under A–D', () => {
	const display = createQuizDisplay(runWithReplies({}));
	const set = display.resolve(7, null, [], null);

	assert.deepEqual(
		set.options.map((displayed) => displayed.option.id),
		[71, 72, 73, 74]
	);
	assert.deepEqual(
		set.options.map((displayed) => displayed.option.text),
		['1898', '1899', '1901', '1902']
	);
	assert.deepEqual(
		set.options.map((displayed) => displayed.letter),
		['A', 'B', 'C', 'D']
	);
	assert.deepEqual(
		set.options.map((displayed) => displayed.chosen),
		[false, false, false, false]
	);
	assert.deepEqual(
		set.options.map((displayed) => displayed.feedback),
		[null, null, null, null]
	);
	assert.equal(set.chosenText, '');
	assert.equal(set.feedback, null);
});

test('each Slot displays its own stored Options under its own A–D labels', () => {
	const display = createQuizDisplay(runWithReplies({}));

	const first = display.resolve(3, 1, [], null);
	const second = display.resolve(3, 2, [], null);

	assert.deepEqual(
		first.options.map((displayed) => displayed.option.id),
		[31, 32, 33, 34]
	);
	assert.deepEqual(
		second.options.map((displayed) => displayed.option.id),
		[41, 42, 43, 44]
	);
	assert.deepEqual(
		first.options.map((displayed) => displayed.letter),
		['A', 'B', 'C', 'D']
	);
	assert.deepEqual(
		second.options.map((displayed) => displayed.letter),
		['A', 'B', 'C', 'D']
	);

	// A whole answer and a Slot answer are different keys for the same Question number.
	assert.deepEqual(display.optionsFor(3, null), []);
	assert.deepEqual(display.optionsFor(7, 1), []);
	assert.deepEqual(
		display.optionsFor(3, 1).map((candidate) => candidate.id),
		[31, 32, 33, 34]
	);
});

test('a resumed payload resolves the chosen text by Option id in every Slot shape', () => {
	const resumed = runWithReplies({
		'7': [{ slot: null, optionId: 72 }],
		'3': [
			{ slot: 1, optionId: 33 },
			{ slot: 2, optionId: 41 }
		]
	});
	const display = createQuizDisplay(resumed);

	const whole = display.resolve(7, null, resumed.replies['7'] ?? [], null);
	assert.equal(whole.chosenText, '1899');
	assert.deepEqual(
		whole.options.map((displayed) => displayed.chosen),
		[false, true, false, false]
	);

	const firstSlot = display.resolve(3, 1, resumed.replies['3'] ?? [], null);
	assert.equal(firstSlot.chosenText, 'Ridge');
	assert.deepEqual(
		firstSlot.options.map((displayed) => displayed.chosen),
		[false, false, true, false]
	);

	const secondSlot = display.resolve(3, 2, resumed.replies['3'] ?? [], null);
	assert.equal(secondSlot.chosenText, '1898');
	assert.deepEqual(
		secondSlot.options.map((displayed) => displayed.chosen),
		[true, false, false, false]
	);
});

test('Feedback marks a chosen correct Option as correct and leaves the rest plain', () => {
	const display = createQuizDisplay(runWithReplies({}));
	const choices = [{ slot: null, optionId: 72 }];
	const reveal: QuizFeedbackReveal = {
		correct: true,
		choices: [{ slot: null, correct: true, correctOptionId: null }]
	};

	const set = display.resolve(7, null, choices, reveal);

	assert.equal(set.chosenText, '1899');
	assert.equal(set.feedback, 'correct');
	assert.deepEqual(
		set.options.map((displayed) => displayed.feedback),
		[null, 'correct', null, null]
	);
});

test('Feedback marks a chosen wrong Option as wrong and reveals the correct Option', () => {
	const display = createQuizDisplay(runWithReplies({}));
	const choices = [{ slot: null, optionId: 71 }];
	const reveal: QuizFeedbackReveal = {
		correct: false,
		choices: [{ slot: null, correct: false, correctOptionId: 73 }]
	};

	const set = display.resolve(7, null, choices, reveal);

	assert.equal(set.chosenText, '1898');
	assert.equal(set.feedback, 'wrong');
	assert.deepEqual(
		set.options.map((displayed) => displayed.feedback),
		['wrong', null, 'correct', null]
	);
});

test('Feedback resolves each Slot independently, including a correct unchosen Option', () => {
	const display = createQuizDisplay(runWithReplies({}));
	const choices = [
		{ slot: 1, optionId: 31 },
		{ slot: 2, optionId: 44 }
	];
	const reveal: QuizFeedbackReveal = {
		correct: false,
		choices: [
			{ slot: 1, correct: true, correctOptionId: null },
			{ slot: 2, correct: false, correctOptionId: 43 }
		]
	};

	const first = display.resolve(3, 1, choices, reveal);
	const second = display.resolve(3, 2, choices, reveal);

	assert.equal(first.feedback, 'correct');
	assert.deepEqual(
		first.options.map((displayed) => displayed.feedback),
		['correct', null, null, null]
	);

	assert.equal(second.chosenText, '1902');
	assert.equal(second.feedback, 'wrong');
	assert.deepEqual(
		second.options.map((displayed) => displayed.feedback),
		[null, null, 'correct', 'wrong']
	);
});

test('resolving display sets does not mutate the stored payload', () => {
	const display = createQuizDisplay(runWithReplies({}));
	const stored = JSON.stringify(questions);

	display.resolve(7, null, [{ slot: null, optionId: 71 }], {
		correct: false,
		choices: [{ slot: null, correct: false, correctOptionId: 73 }]
	});
	display.resolve(3, 1, [{ slot: 1, optionId: 32 }], null);
	display.optionsFor(3, 2);

	assert.equal(JSON.stringify(questions), stored);
	assert.deepEqual(
		display.optionsFor(7, null).map((candidate) => candidate.id),
		[71, 72, 73, 74]
	);
});
