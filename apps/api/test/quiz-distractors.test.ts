import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { tempDir, runCliAsync } from './cli-helpers';
import {
	deepSeekEnv,
	startFakeDeepSeek,
	userPrompts,
	type FakeDeepSeek,
	type FakeReply
} from './fake-deepseek';

const CLI = fileURLToPath(new URL('../src/quiz/distractors-cli.ts', import.meta.url));

type RawQuestion = Record<string, unknown> & {
	number: number;
	text: string;
	distractors?: string[];
	slots?: Array<{ answer: string; distractors?: string[] }>;
	choice?: { answer: string; distractors?: string[]; multi_item?: boolean };
};

type RawQuiz = { quiz_code: string; name: string; questions: RawQuestion[] };

let fake: FakeDeepSeek | null = null;
afterEach(async () => {
	await fake?.close();
	fake = null;
});

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
	return runCliAsync(CLI, cwd, args, { env });
}

function writeQuiz(cwd: string, quiz: unknown, name = 'quiz.yaml'): string {
	const path = join(cwd, name);
	writeFileSync(path, stringify(quiz));
	return path;
}

function readQuiz(path: string): RawQuiz {
	return parse(readFileSync(path, 'utf8')) as RawQuiz;
}

function questionAt(path: string, number: number): RawQuestion {
	const question = readQuiz(path).questions.find((candidate) => candidate.number === number);
	if (!question) throw new Error(`Question ${number} is missing from ${path}.`);
	return question;
}

/** A fake model reply carrying one JSON array of Distractors. */
function reply(distractors: string[]): FakeReply {
	return { content: JSON.stringify(distractors) };
}

/** An HTTP error that honors Retry-After: 0 so retry tests stay fast. */
function httpError(status: number): FakeReply {
	return { status, headers: { 'Retry-After': '0' } };
}

function inventedQuiz(questions: RawQuestion[]): RawQuiz {
	return { quiz_code: 'invented-distractors', name: 'Invented Distractors', questions };
}

describe('quiz:parse:distractors argument handling', () => {
	it('--help prints the usage and exits zero', async () => {
		const { status, stdout } = await run(tempDir('susanin-quiz-distractors-'), ['--help']);

		expect(status).toBe(0);
		expect(stdout).toContain('Usage: pnpm quiz:parse:distractors --file <yaml>');
		expect(stdout).toContain('DEEPSEEK_API_KEY');
	});

	it('requires --file and refuses instance flags or unknown arguments', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const file = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented shorthand?', answer: 'a' }
		]));

		const noFile = await run(cwd, []);
		expect(noFile.status).toBe(1);
		expect(noFile.stderr).toContain('A Quiz file path is required');
		expect(noFile.stderr).toContain('Usage: pnpm quiz:parse:distractors');

		const emptyValue = await run(cwd, ['--file']);
		expect(emptyValue.status).toBe(1);
		expect(emptyValue.stderr).toContain('--file needs a path');

		const instanceFlag = await run(cwd, ['--dev', '--file', file]);
		expect(instanceFlag.status).toBe(1);
		expect(instanceFlag.stderr).toContain('Unknown argument: --dev');

		const unknown = await run(cwd, ['--file', file, '--force']);
		expect(unknown.status).toBe(1);
		expect(unknown.stderr).toContain('Unknown argument: --force');

		expect(readQuiz(file).questions[0].distractors).toBeUndefined();
	});
});

describe('quiz:parse:distractors validation and configuration', () => {
	it('refuses a missing file naming its path', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const missing = join(cwd, 'absent.yaml');

		const { status, stderr } = await run(cwd, ['--file', missing]);

		expect(status).toBe(1);
		expect(stderr).toContain(`Quiz file not found at ${missing}.`);
	});

	it('refuses an invalid file naming its path and writes nothing', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const invalid = inventedQuiz([
			{ number: 1, text: 'First invented?', answer: 'a' },
			{ number: 1, text: 'Duplicate invented?', answer: 'b' }
		]);
		const path = writeQuiz(cwd, invalid);
		const before = readFileSync(path);
		fake = await startFakeDeepSeek([reply(['x', 'y', 'z'])]);

		const { status, stderr } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(stderr).toContain('Invalid quiz file');
		expect(stderr).toContain('quiz.yaml');
		expect(stderr).toContain('questions.1.number');
		expect(stderr).toContain('duplicate question number');
		expect(fake.requests).toHaveLength(0);
		expect(readFileSync(path)).toEqual(before);
	});

	it('refuses a missing or malformed API key before any model call or write', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented shorthand?', answer: 'a' }
		]));
		const before = readFileSync(path);
		fake = await startFakeDeepSeek([reply(['x', 'y', 'z'])]);

		for (const apiKey of ['', '   ']) {
			const { status, stderr } = await run(cwd, ['--file', path], {
				DEEPSEEK_API_BASE: fake.apiBase,
				DEEPSEEK_API_KEY: apiKey
			});

			expect(status).toBe(1);
			expect(stderr).toContain('DEEPSEEK_API_KEY');
		}

		expect(fake.requests).toHaveLength(0);
		expect(readFileSync(path)).toEqual(before);
	});

	it('requires the configuration even when every Question is already complete', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented shorthand?', answer: 'a', distractors: ['x', 'y', 'z'] }
		]));

		const { status, stderr } = await run(cwd, ['--file', path], {
			DEEPSEEK_API_BASE: 'http://127.0.0.1:1',
			DEEPSEEK_API_KEY: ''
		});

		expect(status).toBe(1);
		expect(stderr).toContain('DEEPSEEK_API_KEY');
	});
});

describe('quiz:parse:distractors generation', () => {
	it('generates only the missing Distractors, requesting exactly the missing count', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{
				number: 1,
				text: 'In what year was the invented Treaty of Sample Bay signed?',
				answer: '1888',
				distractors: ['1848']
			},
			{
				number: 2,
				text: 'The invented Sample Harbour lies at {1} of Example Island and covers {2} square kilometres.',
				slots: [{ answer: 'the south' }, { answer: '1,104' }]
			},
			{
				number: 3,
				text: 'How many invented Sample Points does a completed Imaginary Trail earn?',
				choice: { answer: '24' }
			}
		]));
		fake = await startFakeDeepSeek([
			reply(['1868', '1908']),
			reply(['the north', 'the east', 'the west']),
			reply(['764', '981', '1,421']),
			reply(['21', '27', '30'])
		]);

		const { status, stderr } = await run(
			cwd,
			['--file', path],
			deepSeekEnv(fake.apiBase)
		);

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(4);

		const prompts = userPrompts(fake);
		expect(prompts[0]).toContain('Correct answer: 1888');
		expect(prompts[0]).toContain('Write exactly 2 missing Distractors');
		expect(prompts[0]).toContain('1848');
		expect(prompts[1]).toContain('Option set: Slot 1');
		expect(prompts[1]).toContain('Write exactly 3 missing Distractors');
		expect(prompts[2]).toContain('Option set: Slot 2');
		expect(prompts[2]).toContain('Correct answer: 1,104');
		expect(prompts[3]).toContain('Option set: choice');
		expect(prompts[3]).toContain('Write exactly 3 missing Distractors');
		expect(stderr).toContain('Question 1');
		expect(stderr).toContain('Question 2');
		expect(stderr).toContain('Question 3');

		expect(questionAt(path, 1).distractors).toEqual(['1848', '1868', '1908']);
		expect(questionAt(path, 2).slots).toEqual([
			{ answer: 'the south', distractors: ['the north', 'the east', 'the west'] },
			{ answer: '1,104', distractors: ['764', '981', '1,421'] }
		]);
		expect(questionAt(path, 3).choice).toEqual({
			answer: '24',
			distractors: ['21', '27', '30']
		});
	});

	it('preserves every existing Distractor and makes no call for a complete Question', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{
				number: 1,
				text: 'Invented complete question?',
				answer: 'a',
				distractors: ['keep-one', 'keep-two', 'keep-three']
			},
			{
				number: 2,
				text: 'Invented partial question?',
				choice: {
					multi_item: true,
					answer: 'Keep the group together and count the bags.',
					distractors: ['Keep the group together.']
				}
			}
		]));
		fake = await startFakeDeepSeek([
			reply([
				'Keep the group together and collect every passport.',
				'Count the bags and leave them on the coach.'
			])
		]);

		const { status, stdout } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(stdout).toContain('Skipped 1 complete Question(s).');
		expect(fake.requests).toHaveLength(1);
		expect(userPrompts(fake)[0]).toContain('Invented partial question?');
		expect(questionAt(path, 1).distractors).toEqual([
			'keep-one',
			'keep-two',
			'keep-three'
		]);
		expect(questionAt(path, 2).choice?.distractors).toEqual([
			'Keep the group together.',
			'Keep the group together and collect every passport.',
			'Count the bags and leave them on the coach.'
		]);
	});

	it('does no model calls and leaves a fully generated file untouched', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{
				number: 1,
				text: 'Invented shorthand?',
				answer: 'a',
				distractors: ['x', 'y', 'z']
			},
			{
				number: 2,
				text: 'Invented {1} and {2}?',
				slots: [
					{ answer: 'b', distractors: ['x', 'y', 'z'] },
					{ answer: 'c', distractors: ['x', 'y', 'z'] }
				]
			},
			{
				number: 3,
				text: 'Invented choice?',
				choice: { answer: 'd', distractors: ['x', 'y', 'z'] }
			}
		]));
		const before = readFileSync(path);
		fake = await startFakeDeepSeek([reply(['should-not-be-used'])]);

		const { status, stdout } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(0);
		expect(stdout).toContain('No missing Distractors');
		expect(readFileSync(path)).toEqual(before);
	});

	it('keeps multi-item list Distractors for choice.multi_item and single values otherwise', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{
				number: 1,
				text: 'Which of the following lists exactly the invented ways to protect bags?',
				choice: {
					multi_item: true,
					answer: 'Count the bags, keep the group together, and use the hotel safe.'
				}
			},
			{
				number: 2,
				text: 'How many invented Sample Points does a completed Imaginary Trail earn?',
				choice: { answer: '24' }
			}
		]));
		fake = await startFakeDeepSeek([
			reply([
				'Count the bags and keep the group together.',
				'Count the bags, keep the group together, and collect every passport.',
				'Count the bags, keep the group together, and leave the bags on the coach.'
			]),
			reply(['12', '18', '36'])
		]);

		const { status } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		const prompts = userPrompts(fake);
		expect(prompts[0].toLowerCase()).toContain('multi-item list');
		expect(prompts[0]).toContain('drop one item or add one plausible but wrong item');
		expect(prompts[1]).toContain('single value');
		expect(prompts[1].toLowerCase()).not.toContain('multi-item list');
		expect(questionAt(path, 1).choice?.distractors).toEqual([
			'Count the bags and keep the group together.',
			'Count the bags, keep the group together, and collect every passport.',
			'Count the bags, keep the group together, and leave the bags on the coach.'
		]);
		expect(questionAt(path, 2).choice?.distractors).toEqual(['12', '18', '36']);
	});

	it('asks for the answer units, format, precision and a natural spread, and forbids unusable Options', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented year?', answer: '1888' }
		]));
		fake = await startFakeDeepSeek([reply(['1868', '1908', '1948'])]);

		const { status } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		const system = (
			fake.requests[0].body as { messages: Array<{ role: string; content: string }> }
		).messages.find((message) => message.role === 'system')?.content ?? '';
		for (const phrase of [
			'units',
			'format',
			'precision',
			'natural spread',
			'duplicates',
			'accidentally correct',
			'absurd'
		]) {
			expect(system.toLowerCase()).toContain(phrase);
		}
	});
});

describe('quiz:parse:distractors failure safety', () => {
	it('keeps completed Questions when the model fails on a later Question', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented first?', answer: 'a' },
			{ number: 2, text: 'Invented second?', answer: 'b' },
			{ number: 3, text: 'Invented third?', answer: 'c' }
		]));
		fake = await startFakeDeepSeek([
			reply(['x', 'y', 'z']),
			httpError(500)
		]);

		const { status, stderr } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(stderr).toContain('HTTP 500');
		// One successful call for Question 1, then Question 2's four failed attempts.
		expect(fake.requests).toHaveLength(5);
		expect(questionAt(path, 1).distractors).toEqual(['x', 'y', 'z']);
		expect(questionAt(path, 2).distractors).toBeUndefined();
		expect(questionAt(path, 3).distractors).toBeUndefined();
	});

	it('does not write the in-flight Question after unusable model replies', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented first?', answer: 'a' },
			{ number: 2, text: 'Invented second?', answer: 'b' }
		]));
		fake = await startFakeDeepSeek([
			reply(['x', 'y', 'z']),
			{ content: 'not json at all' }
		]);

		const { status, stderr } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(stderr).toContain('malformed JSON');
		// Question 1 succeeds; Question 2's malformed reply gets one re-attempt.
		expect(fake.requests).toHaveLength(3);
		expect(questionAt(path, 1).distractors).toEqual(['x', 'y', 'z']);
		expect(questionAt(path, 2).distractors).toBeUndefined();
	});

	it('never writes generated Distractors that duplicate the answer or each other', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented year?', answer: '1888' }
		]));
		fake = await startFakeDeepSeek([
			reply(['1888', '1848', '1908']),
			reply(['1848', '1908', '1948'])
		]);

		const { status } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(fake.requests).toHaveLength(2);
		expect(questionAt(path, 1).distractors).toEqual(['1848', '1908', '1948']);
	});

	it('leaves the file untouched when every reply is unusable', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented year?', answer: '1888' }
		]));
		const before = readFileSync(path);
		fake = await startFakeDeepSeek([reply(['1888', '1848', '1908'])]);

		const { status, stderr } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(1);
		expect(stderr).toContain('unusable Distractors');
		expect(fake.requests).toHaveLength(2);
		expect(readFileSync(path)).toEqual(before);
	});

	it('never creates a database or data directory', async () => {
		const cwd = tempDir('susanin-quiz-distractors-');
		const path = writeQuiz(cwd, inventedQuiz([
			{ number: 1, text: 'Invented shorthand?', answer: 'a' }
		]));
		fake = await startFakeDeepSeek([reply(['x', 'y', 'z'])]);

		const { status } = await run(cwd, ['--file', path], deepSeekEnv(fake.apiBase));

		expect(status).toBe(0);
		expect(existsSync(join(cwd, 'data'))).toBe(false);
	});
});
