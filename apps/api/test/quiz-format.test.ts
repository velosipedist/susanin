import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
	parseQuiz,
	quizPlayabilityIssues,
	QuizFormatError,
	serializeQuiz,
	type QuizFile
} from '../src/quiz/format';

const FIXTURE = fileURLToPath(new URL('./fixtures/quiz.yaml', import.meta.url));
const fixtureText = readFileSync(FIXTURE, 'utf8');

type RawQuiz = Record<string, unknown>;

function rawQuiz(overrides: RawQuiz = {}): RawQuiz {
	return {
		quiz_code: 'sample-general-history',
		name: 'Sample General History',
		questions: [
			{
				number: 1,
				text: 'In what year was the invented Treaty of Sample Bay signed?',
				answer: '1888',
				distractors: ['1848', '1868', '1908']
			}
		],
		...overrides
	};
}

function parseRaw(value: unknown): QuizFile {
	return parseQuiz(stringify(value));
}

function expectInvalid(value: unknown, ...fragments: string[]): void {
	try {
		parseRaw(value);
	} catch (error) {
		expect(error).toBeInstanceOf(QuizFormatError);
		const message = (error as QuizFormatError).message;
		for (const fragment of fragments) {
			expect(message).toContain(fragment);
		}
		return;
	}
	throw new Error('Expected the Quiz file to be refused.');
}

describe('Quiz YAML validation', () => {
	it('parses the invented fixture into number order with every Question form', () => {
		const quiz = parseQuiz(fixtureText);

		expect(quiz.code).toBe('sample-general-history');
		expect(quiz.name).toBe('Sample General History');
		expect(quiz.questions.map((question) => [question.number, question.kind])).toEqual([
			[1, 'shorthand'],
			[2, 'slots'],
			[3, 'choice'],
			[4, 'choice']
		]);

		const shorthand = quiz.questions[0];
		expect(shorthand).toEqual(
			expect.objectContaining({ answer: '1888', distractors: ['1848', '1868', '1908'] })
		);

		const slotted = quiz.questions[1];
		if (slotted.kind !== 'slots') throw new Error('expected slots');
		expect(slotted.slots).toEqual([
			{ position: 1, answer: 'the south', distractors: ['the north', 'the east', 'the west'] },
			{ position: 2, answer: '1,104', distractors: ['764', '981', '1,421'] }
		]);

		const multiItem = quiz.questions[2];
		if (multiItem.kind !== 'choice') throw new Error('expected choice');
		expect(multiItem.choice.multiItem).toBe(true);

		const singleValue = quiz.questions[3];
		if (singleValue.kind !== 'choice') throw new Error('expected choice');
		expect(singleValue.choice.multiItem).toBe(false);
	});

	it('sorts Questions by number regardless of array order', () => {
		const quiz = parseRaw(
			rawQuiz({
				questions: [
					{ number: 2, text: 'Second invented question?', answer: 'b', distractors: ['x', 'y', 'z'] },
					{ number: 1, text: 'First invented question?', answer: 'a', distractors: ['x', 'y', 'z'] }
				]
			})
		);
		expect(quiz.questions.map((question) => question.number)).toEqual([1, 2]);
	});

	it('accepts a 2-character code and trims display copy', () => {
		const quiz = parseRaw(rawQuiz({ quiz_code: 'ab', name: '  Trimmed Name  ' }));
		expect(quiz.code).toBe('ab');
		expect(quiz.name).toBe('Trimmed Name');
	});

	it.each([
		['A', 'quiz_code'],
		['a_b', 'quiz_code'],
		['a--b', 'quiz_code'],
		['-ab', 'quiz_code'],
		['ab-', 'quiz_code'],
		['a'.repeat(65), 'quiz_code']
	])('refuses quiz_code %s naming its path', (code, path) => {
		expectInvalid(rawQuiz({ quiz_code: code }), path);
	});

	it('requires a non-empty name and non-empty questions', () => {
		expectInvalid(rawQuiz({ name: '   ' }), 'name');
		expectInvalid(rawQuiz({ questions: [] }), 'questions');
		const missing = rawQuiz();
		delete missing.questions;
		expectInvalid(missing, 'questions');
	});

	it('refuses unknown keys at every level', () => {
		expectInvalid(rawQuiz({ extra: true }), 'extra');
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented?',
						answer: 'a',
						distractors: ['x', 'y', 'z'],
						extra: true
					}
				]
			}),
			'questions.0.extra'
		);
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented {1}?',
						slots: [{ answer: 'a', distractors: ['x', 'y', 'z'], extra: true }]
					}
				]
			}),
			'questions.0.slots.0.extra'
		);
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented?',
						choice: { answer: 'a', distractors: ['x', 'y', 'z'], extra: true }
					}
				]
			}),
			'questions.0.choice.extra'
		);
	});

	it('refuses duplicate Question numbers naming the offending path', () => {
		expectInvalid(
			rawQuiz({
				questions: [
					{ number: 1, text: 'One?', answer: 'a', distractors: ['x', 'y', 'z'] },
					{ number: 1, text: 'Another?', answer: 'b', distractors: ['x', 'y', 'z'] }
				]
			}),
			'questions.1.number',
			'duplicate question number'
		);
	});

	it('requires exactly one of answer, slots or choice', () => {
		expectInvalid(
			rawQuiz({ questions: [{ number: 1, text: 'Invented?' }] }),
			'questions.0',
			'exactly one of answer, slots or choice'
		);
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented?',
						answer: 'a',
						choice: { answer: 'a', distractors: ['x', 'y', 'z'] }
					}
				]
			}),
			'questions.0',
			'exactly one of answer, slots or choice'
		);
	});

	it('refuses markers in a shorthand or choice text', () => {
		expectInvalid(
			rawQuiz({
				questions: [
					{ number: 1, text: 'Invented {1}?', answer: 'a', distractors: ['x', 'y', 'z'] }
				]
			}),
			'questions.0.text',
			'no {n} markers'
		);
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented {1}?',
						choice: { answer: 'a', distractors: ['x', 'y', 'z'] }
					}
				]
			}),
			'questions.0.text',
			'no {n} markers'
		);
	});

	it('requires every marker 1..N exactly once in a slotted text', () => {
		const slots = [
			{ answer: 'a', distractors: ['x', 'y', 'z'] },
			{ answer: 'b', distractors: ['x', 'y', 'z'] }
		];
		for (const text of ['Invented {1}?', 'Invented {1} and {1}?', 'Invented {1}, {2} and {3}?']) {
			expectInvalid(
				rawQuiz({ questions: [{ number: 1, text, slots }] }),
				'questions.0.text',
				'marker'
			);
		}
	});

	it('refuses a non-boolean choice.multi_item and defaults it to false', () => {
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented?',
						choice: { answer: 'a', distractors: ['x', 'y', 'z'], multi_item: 'yes' }
					}
				]
			}),
			'questions.0.choice.multi_item'
		);

		const quiz = parseRaw(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented?',
						choice: { answer: 'a', distractors: ['x', 'y', 'z'] }
					}
				]
			})
		);
		const question = quiz.questions[0];
		if (question.kind !== 'choice') throw new Error('expected choice');
		expect(question.choice.multiItem).toBe(false);
	});

	it('refuses empty values', () => {
		expectInvalid(rawQuiz({ name: '' }), 'name');
		expectInvalid(
			rawQuiz({ questions: [{ number: 1, text: '   ', answer: 'a' }] }),
			'questions.0.text'
		);
		expectInvalid(
			rawQuiz({
				questions: [{ number: 1, text: 'Invented?', answer: '  ', distractors: [] }]
			}),
			'questions.0.answer'
		);
		expectInvalid(
			rawQuiz({
				questions: [
					{ number: 1, text: 'Invented?', answer: 'a', distractors: ['x', '   ', 'z'] }
				]
			}),
			'questions.0.distractors.1'
		);
	});

	it('refuses duplicate or answer-equal Distractors after trimming', () => {
		expectInvalid(
			rawQuiz({
				questions: [
					{ number: 1, text: 'Invented?', answer: 'a', distractors: ['x', ' x ', 'z'] }
				]
			}),
			'questions.0.distractors.1',
			'duplicate Distractor'
		);
		expectInvalid(
			rawQuiz({
				questions: [
					{ number: 1, text: 'Invented?', answer: ' a ', distractors: ['a', 'y', 'z'] }
				]
			}),
			'questions.0.distractors.0',
			'must differ'
		);
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented {1}?',
						slots: [{ answer: 'a', distractors: ['x', ' x ', 'z'] }]
					}
				]
			}),
			'questions.0.slots.0.distractors.1'
		);
	});

	it('refuses Distractors in the wrong place for a Question shape', () => {
		expectInvalid(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented {1}?',
						slots: [{ answer: 'a', distractors: ['x', 'y', 'z'] }],
						distractors: ['x', 'y', 'z']
					}
				]
			}),
			'questions.0.distractors'
		);
	});

	it('accepts a generated-later file with missing Distractors', () => {
		const quiz = parseRaw(
			rawQuiz({
				questions: [
					{ number: 1, text: 'Invented?', answer: 'a' },
					{
						number: 2,
						text: 'Invented {1}?',
						slots: [{ answer: 'b' }]
					},
					{
						number: 3,
						text: 'Invented whole answer?',
						choice: { answer: 'c' }
					}
				]
			})
		);

		expect(quizPlayabilityIssues(quiz)).toEqual([
			{
				path: 'questions[0].distractors',
				message: 'Question 1 (Slot 1): exactly three Distractors are required, found 0'
			},
			{
				path: 'questions[1].slots[0].distractors',
				message: 'Question 2 (Slot 1): exactly three Distractors are required, found 0'
			},
			{
				path: 'questions[2].choice.distractors',
				message: 'Question 3 (choice): exactly three Distractors are required, found 0'
			}
		]);
	});

	it('reports too many Distractors as not playable', () => {
		const quiz = parseRaw(
			rawQuiz({
				questions: [
					{
						number: 1,
						text: 'Invented?',
						choice: { answer: 'a', distractors: ['w', 'x', 'y', 'z'] }
					}
				]
			})
		);
		expect(quizPlayabilityIssues(quiz)).toEqual([
			{
				path: 'questions[0].choice.distractors',
				message: 'Question 1 (choice): exactly three Distractors are required, found 4'
			}
		]);
	});

	it('refuses YAML syntax errors with the line number', () => {
		try {
			parseQuiz('quiz_code: [unclosed\n');
		} catch (error) {
			expect(error).toBeInstanceOf(QuizFormatError);
			expect((error as QuizFormatError).message).toMatch(/YAML syntax error/);
			return;
		}
		throw new Error('Expected a YAML syntax error.');
	});
});

describe('Quiz YAML serialization', () => {
	it('round-trips the fixture through parse, serialize and parse', () => {
		const quiz = parseQuiz(fixtureText);

		expect(parseQuiz(serializeQuiz(quiz))).toEqual(quiz);
	});

	it('omits empty Distractor lists and false multi_item', () => {
		const quiz = parseRaw(
			rawQuiz({
				questions: [
					{ number: 1, text: 'Invented?', answer: 'a' },
					{
						number: 2,
						text: 'Invented whole answer?',
						choice: { answer: 'b', multi_item: false }
					}
				]
			})
		);
		const serialized = parse(serializeQuiz(quiz)) as {
			questions: Array<Record<string, unknown>>;
		};
		const choice = serialized.questions[1].choice as Record<string, unknown>;

		expect(serialized.questions[0]).not.toHaveProperty('distractors');
		expect(choice).not.toHaveProperty('distractors');
		expect(choice).not.toHaveProperty('multi_item');
	});
});
