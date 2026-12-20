import { describe, expect, it } from 'vitest';
import {
	finishReady,
	firstUnansweredIndex,
	focusedSlotPosition,
	nextReady,
	nextUnansweredIndex,
	questionAnswered,
	questionSlotPositions,
	quizResultCounts,
	replyChoicesComplete,
	runProgressFraction,
	type QuizReplyChoice
} from '@susanin/shared';

const slotted = { slots: [{ position: 1 }, { position: 2 }] };
const whole = { slots: [] };

function choices(...pairs: Array<[number | null, number]>): QuizReplyChoice[] {
	return pairs.map(([slot, optionId]) => ({ slot, optionId }));
}

describe('Quiz reply rules', () => {
	it('expects one choice per Slot, or one whole answer for a Slot-less Question', () => {
		expect(questionSlotPositions(slotted)).toEqual([1, 2]);
		expect(questionSlotPositions(whole)).toEqual([null]);
	});

	it('accepts exactly the expected choices and rejects missing, extra, duplicate or unknown Slots', () => {
		expect(replyChoicesComplete(slotted, choices([1, 10], [2, 20]))).toBe(true);
		expect(replyChoicesComplete(slotted, choices([2, 20], [1, 10]))).toBe(true);
		expect(replyChoicesComplete(whole, choices([null, 30]))).toBe(true);

		expect(replyChoicesComplete(slotted, choices([1, 10]))).toBe(false);
		expect(replyChoicesComplete(slotted, choices([1, 10], [1, 11]))).toBe(false);
		expect(replyChoicesComplete(slotted, choices([1, 10], [3, 20]))).toBe(false);
		expect(replyChoicesComplete(slotted, choices([1, 10], [2, 20], [null, 30]))).toBe(false);
		expect(replyChoicesComplete(whole, choices([1, 10]))).toBe(false);
	});

	it('keeps Next enabled for a Question with Slots, but requires a whole answer for a Slot-less Question', () => {
		expect(nextReady(slotted, [])).toBe(true);
		expect(nextReady(slotted, choices([1, 10]))).toBe(true);
		expect(nextReady(slotted, choices([1, 10], [2, 20]))).toBe(true);

		expect(nextReady(whole, [])).toBe(false);
		expect(nextReady(whole, choices([1, 10]))).toBe(false);
		expect(nextReady(whole, choices([null, 30]))).toBe(true);
	});

	it("resolves a Question by a complete answer or a Don't know marker", () => {
		expect(questionAnswered(slotted, choices([1, 10], [2, 20]), false)).toBe(true);
		expect(questionAnswered(slotted, [], true)).toBe(true);
		expect(questionAnswered(whole, choices([null, 30]), false)).toBe(true);
		expect(questionAnswered(whole, [], true)).toBe(true);

		expect(questionAnswered(slotted, choices([1, 10]), false)).toBe(false);
		expect(questionAnswered(whole, [], false)).toBe(false);
	});
});

describe('Quiz slot focus rules', () => {
	it('keeps one Slot of a Question with Slots focused, falling back to the first', () => {
		expect(focusedSlotPosition(slotted, null)).toBe(1);
		expect(focusedSlotPosition(slotted, 2)).toBe(2);
		expect(focusedSlotPosition(slotted, 9)).toBe(1);
		expect(focusedSlotPosition(whole, null)).toBeNull();
		expect(focusedSlotPosition(whole, 2)).toBeNull();
	});
});

describe('Quiz run stepping rules', () => {
	it('finds the next unanswered Question with wrap-around', () => {
		const answered = [true, false, true, false];

		expect(nextUnansweredIndex(4, 0, answered)).toBe(1);
		expect(nextUnansweredIndex(4, 1, answered)).toBe(3);
		expect(nextUnansweredIndex(4, 3, answered)).toBe(1);
		expect(nextUnansweredIndex(4, 0, [true, true, true, false])).toBe(3);
		expect(nextUnansweredIndex(4, 3, [true, true, true, false])).toBe(3);
		expect(nextUnansweredIndex(4, 0, [true, true, true, true])).toBeNull();
	});

	it('finds the first unanswered Question when a run starts or resumes', () => {
		expect(firstUnansweredIndex([false, false])).toBe(0);
		expect(firstUnansweredIndex([true, false, true])).toBe(1);
		expect(firstUnansweredIndex([true, true])).toBeNull();
		expect(firstUnansweredIndex([])).toBeNull();
	});

	it('is ready to finish only when every Question is answered', () => {
		expect(finishReady([true, true])).toBe(true);
		expect(finishReady([true, false])).toBe(false);
		expect(finishReady([])).toBe(false);
	});
});

describe('Quiz progress and result rules', () => {
	it('turns answered Questions into a 0–1 progress fraction', () => {
		expect(runProgressFraction(0, 4)).toBe(0);
		expect(runProgressFraction(1, 4)).toBe(0.25);
		expect(runProgressFraction(4, 4)).toBe(1);
		expect(runProgressFraction(9, 4)).toBe(1);
		expect(runProgressFraction(1, 0)).toBe(0);
	});

	it('counts correct, failed and total Questions', () => {
		expect(quizResultCounts([true, false, true])).toEqual({
			correct: 2,
			failed: 1,
			total: 3
		});
		expect(quizResultCounts([])).toEqual({ correct: 0, failed: 0, total: 0 });
	});
});
