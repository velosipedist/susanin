import { describe, expect, it } from 'vitest';
import { ExtractionError } from '../src/extract/fields';
import { parseDistractorReply, type DistractorRequest } from '../src/quiz/distractors';

const REQUEST: DistractorRequest = {
	questionNumber: 1,
	questionText: 'In what year was the invented Treaty of Sample Bay signed?',
	label: 'Slot 1',
	answer: '1888',
	existingDistractors: ['1848'],
	missingCount: 2,
	multiItem: false,
	isChoice: false
};

function parse(content: unknown): string[] {
	return parseDistractorReply(JSON.stringify(content), REQUEST);
}

function expectRefused(content: unknown, ...fragments: string[]): void {
	try {
		parse(content);
	} catch (error) {
		expect(error).toBeInstanceOf(ExtractionError);
		const message = (error as ExtractionError).message;
		for (const fragment of fragments) {
			expect(message).toContain(fragment);
		}
		return;
	}
	throw new Error('Expected the reply to be refused.');
}

describe('Distractor reply parsing', () => {
	it('trims the values it returns', () => {
		expect(parse([' 1868 ', ' 1908 '])).toEqual(['1868', '1908']);
	});

	it('accepts a fenced JSON reply and a distracting wrapper object', () => {
		expect(parseDistractorReply('```json\n["1868", "1908"]\n```', REQUEST)).toEqual([
			'1868',
			'1908'
		]);
		expect(parse({ distractors: ['1868', '1908'] })).toEqual(['1868', '1908']);
	});

	it('refuses malformed JSON and a reply without an array', () => {
		expect(() => parseDistractorReply('not json', REQUEST)).toThrow(
			'malformed JSON for Distractors'
		);
		expectRefused({ values: ['1868', '1908'] }, 'not a JSON array of Distractors');
	});

	it.each([
		[['1868'], 'returned 1 Distractors; exactly 2 were requested'],
		[['1868', '1908', '1948'], 'returned 3 Distractors; exactly 2 were requested'],
		[['1868', 1908], 'not a string'],
		[['1868', '   '], 'empty after trimming'],
		[['1888', '1868'], 'repeats the correct answer'],
		[['1848', '1868'], 'Duplicate Distractor "1848"'],
		[['1868', '1868'], 'Duplicate Distractor "1868"']
	])('refuses %j', (content, fragment) => {
		expectRefused(content, fragment);
	});
});
