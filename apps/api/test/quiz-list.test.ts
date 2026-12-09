import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	blindRunSummaryStatus,
	feedbackAvailable,
	quizRating,
	type QuizListResponse
} from '@susanin/shared';
import {
	accounts,
	blindDontKnows,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes
} from '../src/db/schema';
import { parseQuiz } from '../src/quiz/format';
import { persistQuiz } from '../src/quiz/persist';
import {
	cookieForLearner,
	createTestApi,
	onboardLearner,
	signIn,
	type TestApi
} from './helpers';

const FIXTURE = fileURLToPath(new URL('./fixtures/quiz.yaml', import.meta.url));

function seedFixtureQuiz(api: TestApi): void {
	persistQuiz({ db: api.db, quiz: parseQuiz(readFileSync(FIXTURE, 'utf8')) });
}

function seedSecondQuiz(api: TestApi): void {
	persistQuiz({
		db: api.db,
		quiz: {
			code: 'another-quiz',
			name: 'Another Invented Quiz',
			questions: [
				{
					kind: 'choice',
					number: 1,
					text: 'Which invented value is correct?',
					choice: {
						answer: 'Alpha',
						distractors: ['Beta', 'Gamma', 'Delta'],
						multiItem: false
					}
				}
			]
		}
	});
}

function quizId(api: TestApi, code: string): number {
	const row = api.db.select({ id: quizzes.id }).from(quizzes).where(eq(quizzes.code, code)).get();
	if (!row) throw new Error(`Missing Quiz ${code}`);
	return row.id;
}

function accountIdFor(api: TestApi, telegramId: number): number {
	const row = api.db
		.select({ id: accounts.id })
		.from(accounts)
		.where(eq(accounts.telegramId, telegramId))
		.get();
	if (!row) throw new Error(`Missing Account ${telegramId}`);
	return row.id;
}

function questionsOf(api: TestApi, quizCode: string) {
	return api.db
		.select()
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quizId(api, quizCode)))
		.orderBy(quizQuestions.number)
		.all();
}

function optionsOf(api: TestApi, questionId: number, slotId: number | null) {
	return api.db
		.select()
		.from(quizOptions)
		.where(eq(quizOptions.questionId, questionId))
		.orderBy(quizOptions.position)
		.all()
		.filter((option) => option.slotId === slotId);
}

function slotsOf(api: TestApi, questionId: number) {
	return api.db
		.select()
		.from(quizSlots)
		.where(eq(quizSlots.questionId, questionId))
		.orderBy(quizSlots.position)
		.all();
}

function addBlindRun(
	api: TestApi,
	input: {
		quizCode: string;
		accountId: number;
		status: 'incomplete' | 'completed';
		startedAt?: number;
		completedAt?: number;
	}
): number {
	const run = api.db
		.insert(blindRuns)
		.values({
			quizId: quizId(api, input.quizCode),
			accountId: input.accountId,
			status: input.status,
			startedAt: input.startedAt ?? 10,
			completedAt: input.completedAt ?? (input.status === 'completed' ? 20 : null)
		})
		.returning({ id: blindRuns.id })
		.get();
	if (!run) throw new Error('Could not insert Blind Run');
	return run.id;
}

/** Answers one Question in a Blind Run, choosing only correct or only wrong Options. */
function answerBlindQuestion(
	api: TestApi,
	input: { runId: number; questionId: number; correct: boolean }
): void {
	const slots = slotsOf(api, input.questionId);
	const slotIds: (number | null)[] = slots.length === 0 ? [null] : slots.map((slot) => slot.id);

	for (const slotId of slotIds) {
		const options = optionsOf(api, input.questionId, slotId);
		const option = options.find((candidate) => candidate.isCorrect === input.correct);
		if (!option) throw new Error(`Missing ${input.correct ? 'correct' : 'wrong'} Option`);
		api.db
			.insert(blindReplyChoices)
			.values({
				runId: input.runId,
				questionId: input.questionId,
				slotId,
				optionId: option.id
			})
			.run();
	}
}

/** Records a deliberate Don't know marker for one Question. */
function markBlindQuestion(api: TestApi, input: { runId: number; questionId: number }): void {
	api.db
		.insert(blindDontKnows)
		.values({ runId: input.runId, questionId: input.questionId })
		.run();
}

/** Creates a completed Blind Result where every Question but the last is correct. */
function addCompletedBlindResult(
	api: TestApi,
	input: { quizCode: string; accountId: number }
): void {
	const runId = addBlindRun(api, {
		quizCode: input.quizCode,
		accountId: input.accountId,
		status: 'completed'
	});
	const questions = questionsOf(api, input.quizCode);

	for (const [index, question] of questions.entries()) {
		answerBlindQuestion(api, {
			runId,
			questionId: question.id,
			correct: index < questions.length - 1
		});
	}
}

function addFeedbackRun(
	api: TestApi,
	input: {
		quizCode: string;
		accountId: number;
		questionNumbers: number[];
		answeredNumbers?: number[];
	}
): number {
	const run = api.db
		.insert(feedbackRuns)
		.values({
			quizId: quizId(api, input.quizCode),
			accountId: input.accountId,
			blindRunId: null,
			status: 'incomplete',
			startedAt: 30
		})
		.returning({ id: feedbackRuns.id })
		.get();
	if (!run) throw new Error('Could not insert Feedback Run');

	const questions = questionsOf(api, input.quizCode);
	for (const number of input.questionNumbers) {
		const question = questions.find((candidate) => candidate.number === number);
		if (!question) throw new Error(`Missing Question ${number}`);
		api.db.insert(feedbackRunQuestions).values({ runId: run.id, questionId: question.id }).run();

		if (!input.answeredNumbers?.includes(number)) continue;

		const slots = slotsOf(api, question.id);
		const slotIds: (number | null)[] = slots.length === 0 ? [null] : slots.map((slot) => slot.id);
		for (const slotId of slotIds) {
			const option = optionsOf(api, question.id, slotId).find(
				(candidate) => candidate.isCorrect
			);
			if (!option) throw new Error('Missing correct Option');
			api.db
				.insert(feedbackReplyChoices)
				.values({
					runId: run.id,
					questionId: question.id,
					slotId,
					optionId: option.id
				})
				.run();
		}
	}

	return run.id;
}

async function listFor(api: TestApi, cookie: string): Promise<QuizListResponse> {
	const response = await api.app.request('/api/quizzes', { headers: { cookie } });
	expect(response.status).toBe(200);
	return (await response.json()) as QuizListResponse;
}

describe('Quiz list over HTTP', () => {
	it('lists every installed Quiz with a null Rating and no runs', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		seedSecondQuiz(api);
		const cookie = await cookieForLearner(api, 8301);

		const list = await listFor(api, cookie);

		expect(list).toEqual({
			quizzes: [
				{
					code: 'another-quiz',
					name: 'Another Invented Quiz',
					rating: null,
					blind: { status: 'none', answered: 0, total: 1 },
					feedback: { available: false, status: 'none', answered: 0, total: 0 }
				},
				{
					code: 'sample-general-history',
					name: 'Sample General History',
					rating: null,
					blind: { status: 'none', answered: 0, total: 4 },
					feedback: { available: false, status: 'none', answered: 0, total: 0 }
				}
			]
		});
		api.close();
	});

	it('returns an empty list when no Quiz is installed', async () => {
		const api = createTestApi();
		const cookie = await cookieForLearner(api, 8302);

		expect(await listFor(api, cookie)).toEqual({ quizzes: [] });
		api.close();
	});

	it('keeps the Rating null while only an unfinished Blind Run exists', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8303);
		const runId = addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8303),
			status: 'incomplete'
		});
		const [first] = questionsOf(api, 'sample-general-history');
		answerBlindQuestion(api, { runId, questionId: first.id, correct: true });

		const list = await listFor(api, cookie);

		expect(list.quizzes[0].rating).toBeNull();
		expect(list.quizzes[0].blind).toEqual({ status: 'incomplete', answered: 1, total: 4 });
		api.close();
	});

	it('keeps the completed Blind Result in view while a fresh retry has no reply', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8312);
		const accountId = accountIdFor(api, 8312);
		addCompletedBlindResult(api, { quizCode: 'sample-general-history', accountId });
		addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId,
			status: 'incomplete',
			startedAt: 30
		});

		const list = await listFor(api, cookie);

		expect(list.quizzes[0].rating).toBe(75);
		expect(list.quizzes[0].blind).toEqual({ status: 'completed', answered: 4, total: 4 });
		expect(list.quizzes[0].feedback.available).toBe(true);
		api.close();
	});

	it('reports an unfinished Blind Run with a partial Slot reply but no answered Question', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8304);
		const runId = addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8304),
			status: 'incomplete'
		});
		const questions = questionsOf(api, 'sample-general-history');
		const slotted = questions.find((question) => question.number === 2)!;
		const [firstSlot] = slotsOf(api, slotted.id);
		const option = optionsOf(api, slotted.id, firstSlot.id)[0];
		api.db
			.insert(blindReplyChoices)
			.values({ runId, questionId: slotted.id, slotId: firstSlot.id, optionId: option.id })
			.run();

		const list = await listFor(api, cookie);

		expect(list.quizzes[0].blind).toEqual({ status: 'incomplete', answered: 0, total: 4 });
		api.close();
	});

	it("counts a Don't know marker as an answered failure in an open run", async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8314);
		const runId = addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8314),
			status: 'incomplete'
		});
		const [first] = questionsOf(api, 'sample-general-history');
		markBlindQuestion(api, { runId, questionId: first.id });

		const list = await listFor(api, cookie);

		expect(list.quizzes[0].rating).toBeNull();
		expect(list.quizzes[0].blind).toEqual({ status: 'incomplete', answered: 1, total: 4 });
		api.close();
	});

	it("shows a continuation of only Don't know markers as the current incomplete run", async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8317);
		const accountId = accountIdFor(api, 8317);
		const runId = addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId,
			status: 'completed'
		});
		for (const question of questionsOf(api, 'sample-general-history')) {
			markBlindQuestion(api, { runId, questionId: question.id });
		}

		const changed = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		changed.questions.push({
			kind: 'choice',
			number: 5,
			text: 'What is the invented Sample Trail colour?',
			choice: {
				answer: 'teal',
				distractors: ['amber', 'violet', 'scarlet'],
				multiItem: false
			}
		});
		persistQuiz({ db: api.db, quiz: changed });

		const list = await listFor(api, cookie);

		expect(list.quizzes[0]).toMatchObject({
			rating: 0,
			blind: { status: 'incomplete', answered: 4, total: 5 },
			feedback: { available: true, status: 'none', answered: 0, total: 0 }
		});
		const runs = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.quizId, quizId(api, 'sample-general-history')))
			.all();
		const continuation = runs.find((run) => run.status === 'incomplete')!;
		expect(
			api.db
				.select()
				.from(blindDontKnows)
				.where(eq(blindDontKnows.runId, continuation.id))
				.all()
		).toHaveLength(4);
		expect(
			api.db
				.select()
				.from(blindReplyChoices)
				.where(eq(blindReplyChoices.runId, continuation.id))
				.all()
		).toEqual([]);
		api.close();
	});

	it("excludes a Don't know marker from the Rating and offers Feedback for it", async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8315);
		const runId = addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8315),
			status: 'completed'
		});
		for (const question of questionsOf(api, 'sample-general-history')) {
			if (question.number === 4) {
				markBlindQuestion(api, { runId, questionId: question.id });
			} else {
				answerBlindQuestion(api, { runId, questionId: question.id, correct: true });
			}
		}

		const list = await listFor(api, cookie);

		expect(list.quizzes[0]).toMatchObject({
			rating: 75,
			blind: { status: 'completed', answered: 4, total: 4 },
			feedback: { available: true, status: 'none', answered: 0, total: 0 }
		});
		api.close();
	});

	it("keeps a preserved Don't know failed in the Rating and Feedback after a content edit", async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8316);
		const runId = addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8316),
			status: 'completed'
		});
		for (const question of questionsOf(api, 'sample-general-history')) {
			if (question.number === 1) {
				markBlindQuestion(api, { runId, questionId: question.id });
			} else {
				answerBlindQuestion(api, { runId, questionId: question.id, correct: true });
			}
		}

		const changed = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		const q1 = changed.questions.find((question) => question.number === 1)!;
		if (q1.kind !== 'shorthand') throw new Error('Expected shorthand Question 1');
		q1.text = 'Edited: in what year was the invented Treaty of Sample Bay signed?';
		q1.distractors[0] = '1849';
		persistQuiz({ db: api.db, quiz: changed });

		const list = await listFor(api, cookie);
		expect(list.quizzes[0]).toMatchObject({
			rating: 75,
			blind: { status: 'completed', answered: 4, total: 4 },
			feedback: { available: true, status: 'none', answered: 0, total: 0 }
		});

		const response = await api.app.request(
			'/api/quizzes/sample-general-history/feedback-run',
			{ method: 'POST', headers: { cookie } }
		);
		expect(response.status).toBe(200);
		const feedback = (await response.json()) as { questions: { number: number }[] };
		expect(feedback.questions.map((question) => question.number)).toEqual([1]);
		api.close();
	});

	it('derives the Rating from the latest completed Blind Result and unlocks Learn', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8305);
		addCompletedBlindResult(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8305)
		});

		const list = await listFor(api, cookie);

		expect(list.quizzes[0].rating).toBe(75);
		expect(list.quizzes[0].blind).toEqual({ status: 'completed', answered: 4, total: 4 });
		expect(list.quizzes[0].feedback).toEqual({
			available: true,
			status: 'none',
			answered: 0,
			total: 0
		});
		api.close();
	});

	it('recomputes the Rating over current Questions after a re-persist', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8313);
		const accountId = accountIdFor(api, 8313);
		addCompletedBlindResult(api, { quizCode: 'sample-general-history', accountId });

		const changed = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		const q2 = changed.questions.find((question) => question.number === 2)!;
		if (q2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		q2.slots[1].answer = '1,105';
		changed.questions.push({
			kind: 'choice',
			number: 5,
			text: 'What is the invented Sample Trail colour?',
			choice: {
				answer: 'teal',
				distractors: ['amber', 'violet', 'scarlet'],
				multiItem: false
			}
		});
		persistQuiz({ db: api.db, quiz: changed });

		const list = await listFor(api, cookie);

		expect(list.quizzes[0]).toMatchObject({
			rating: 40,
			blind: { status: 'incomplete', answered: 3, total: 5 },
			feedback: { available: true, status: 'none', answered: 0, total: 0 }
		});
		const runs = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.quizId, quizId(api, 'sample-general-history')))
			.all();
		expect(runs).toHaveLength(2);
		expect(runs).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ status: 'completed' }),
				expect.objectContaining({ status: 'incomplete' })
			])
		);
		api.close();
	});

	it('hides Learn after a perfect Blind Result', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8306);
		const accountId = accountIdFor(api, 8306);
		const runId = addBlindRun(api, {
			quizCode: 'sample-general-history',
			accountId,
			status: 'completed'
		});
		for (const question of questionsOf(api, 'sample-general-history')) {
			answerBlindQuestion(api, { runId, questionId: question.id, correct: true });
		}

		const list = await listFor(api, cookie);

		expect(list.quizzes[0].rating).toBe(100);
		expect(list.quizzes[0].feedback.available).toBe(false);
		api.close();
	});

	it('reports a resumable Feedback Run snapshot without a completed Blind Result', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8307);
		addFeedbackRun(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8307),
			questionNumbers: [1, 4],
			answeredNumbers: [1]
		});

		const list = await listFor(api, cookie);

		expect(list.quizzes[0].rating).toBeNull();
		expect(list.quizzes[0].feedback).toEqual({
			available: true,
			status: 'incomplete',
			answered: 1,
			total: 2
		});
		api.close();
	});

	it('shows every Quiz to every Group while Ratings stay per learner', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const groupA = await cookieForLearner(api, 8308, 'A');
		const groupB = await cookieForLearner(api, 8309, 'B');
		addCompletedBlindResult(api, {
			quizCode: 'sample-general-history',
			accountId: accountIdFor(api, 8309)
		});

		const listA = await listFor(api, groupA);
		const listB = await listFor(api, groupB);

		expect(listA.quizzes.map((quiz) => quiz.code)).toEqual(['sample-general-history']);
		expect(listB.quizzes.map((quiz) => quiz.code)).toEqual(['sample-general-history']);
		expect(listA.quizzes[0].rating).toBeNull();
		expect(listB.quizzes[0].rating).toBe(75);
		api.close();
	});

	it('requires the same grouped learner session as the home route', async () => {
		const api = createTestApi();

		const anonymous = await api.app.request('/api/quizzes');
		const anonymousHome = await api.app.request('/api/home');
		expect(anonymous.status).toBe(401);
		expect(await anonymous.json()).toEqual({ error: 'unauthorized' });
		expect(anonymousHome.status).toBe(401);
		expect(await anonymousHome.json()).toEqual({ error: 'unauthorized' });

		const ungrouped = await signIn(api, { telegramId: 8310, firstName: 'Mei' });
		expect(ungrouped.response.status).toBe(403);
		expect(await ungrouped.response.json()).toEqual({ error: 'onboarding-required' });

		await onboardLearner(api, { telegramId: 8311, firstName: 'Mei', group: 'B' });
		const { cookie } = await signIn(api, { telegramId: 8311, firstName: 'Mei' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8311))
			.run();

		const quizzesResponse = await api.app.request('/api/quizzes', { headers: { cookie } });
		const homeResponse = await api.app.request('/api/home', { headers: { cookie } });
		expect(quizzesResponse.status).toBe(403);
		expect(await quizzesResponse.json()).toEqual({ error: 'group-required' });
		expect(homeResponse.status).toBe(403);
		expect(await homeResponse.json()).toEqual({ error: 'group-required' });
		api.close();
	});
});

describe('Quiz list rules', () => {
	it('derives the Rating only from a completed Blind Result, rounded to a percentage', () => {
		expect(quizRating(null)).toBeNull();
		expect(quizRating({ correct: 0, total: 0 })).toBeNull();
		expect(quizRating({ correct: 0, total: 4 })).toBe(0);
		expect(quizRating({ correct: 3, total: 4 })).toBe(75);
		expect(quizRating({ correct: 2, total: 3 })).toBe(67);
		expect(quizRating({ correct: 4, total: 4 })).toBe(100);
	});

	it('treats an open run as invisible until it has a reply', () => {
		expect(blindRunSummaryStatus(null, false)).toBe('none');
		expect(blindRunSummaryStatus('incomplete', false)).toBe('none');
		expect(blindRunSummaryStatus('incomplete', true)).toBe('incomplete');
		expect(blindRunSummaryStatus('completed', false)).toBe('completed');
	});

	it('offers Learn only while the latest Blind Result failed or Feedback is in progress', () => {
		expect(feedbackAvailable(null, null)).toBe(false);
		expect(feedbackAvailable(0, null)).toBe(false);
		expect(feedbackAvailable(2, null)).toBe(true);
		expect(feedbackAvailable(null, 'incomplete')).toBe(true);
		expect(feedbackAvailable(0, 'incomplete')).toBe(true);
		expect(feedbackAvailable(2, 'completed')).toBe(true);
		expect(feedbackAvailable(0, 'completed')).toBe(false);
	});
});
