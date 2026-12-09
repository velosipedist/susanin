import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
	QuizFeedbackRunView,
	QuizReplyChoice,
	QuizRunView,
	QuizSummary
} from '@susanin/shared';
import {
	accounts,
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
const QUIZ = 'sample-general-history';

function seedFixtureQuiz(api: TestApi): void {
	persistQuiz({ db: api.db, quiz: parseQuiz(readFileSync(FIXTURE, 'utf8')) });
}

function quizRow(api: TestApi) {
	const row = api.db.select().from(quizzes).where(eq(quizzes.code, QUIZ)).get();
	if (!row) throw new Error(`Missing Quiz ${QUIZ}`);
	return row;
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

function questionsOf(api: TestApi) {
	return api.db
		.select()
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quizRow(api).id))
		.orderBy(quizQuestions.number)
		.all();
}

function questionAt(api: TestApi, number: number) {
	const question = questionsOf(api).find((candidate) => candidate.number === number);
	if (!question) throw new Error(`Missing Question ${number}`);
	return question;
}

function slotsOf(api: TestApi, questionId: number) {
	return api.db
		.select()
		.from(quizSlots)
		.where(eq(quizSlots.questionId, questionId))
		.orderBy(quizSlots.position)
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

function optionFor(api: TestApi, questionId: number, slotId: number | null, correct: boolean) {
	const option = optionsOf(api, questionId, slotId).find(
		(candidate) => candidate.isCorrect === correct
	);
	if (!option) throw new Error(`Missing ${correct ? 'correct' : 'wrong'} Option`);
	return option;
}

/** One complete reply for a Question, choosing correct or wrong Options everywhere. */
function choicesFor(api: TestApi, number: number, correct: boolean): QuizReplyChoice[] {
	const question = questionAt(api, number);
	const slots = slotsOf(api, question.id);

	if (slots.length === 0) {
		return [{ slot: null, optionId: optionFor(api, question.id, null, correct).id }];
	}

	return slots.map((slot) => ({
		slot: slot.position,
		optionId: optionFor(api, question.id, slot.id, correct).id
	}));
}

async function writeBlindReply(
	api: TestApi,
	cookie: string,
	number: number,
	choices: QuizReplyChoice[]
): Promise<Response> {
	return api.app.request(`/api/quizzes/${QUIZ}/blind-run/questions/${number}`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify({ choices })
	});
}

/** Completes a Blind Run, failing exactly the named Question numbers. */
async function completeBlindRun(
	api: TestApi,
	cookie: string,
	failed: number[] = []
): Promise<{ correct: number; failed: number; total: number }> {
	const started = await api.app.request(`/api/quizzes/${QUIZ}/blind-run`, {
		method: 'POST',
		headers: { cookie }
	});
	expect(started.status).toBe(200);

	for (const question of questionsOf(api)) {
		const response = await writeBlindReply(
			api,
			cookie,
			question.number,
			choicesFor(api, question.number, !failed.includes(question.number))
		);
		expect(response.status).toBe(200);
	}

	const finished = await api.app.request(`/api/quizzes/${QUIZ}/blind-run/finish`, {
		method: 'POST',
		headers: { cookie }
	});
	expect(finished.status).toBe(200);
	return (await finished.json()) as { correct: number; failed: number; total: number };
}

async function startFeedback(api: TestApi, cookie: string): Promise<Response> {
	return api.app.request(`/api/quizzes/${QUIZ}/feedback-run`, {
		method: 'POST',
		headers: { cookie }
	});
}

async function readFeedback(api: TestApi, cookie: string): Promise<Response> {
	return api.app.request(`/api/quizzes/${QUIZ}/feedback-run`, { headers: { cookie } });
}

async function writeFeedbackReply(
	api: TestApi,
	cookie: string,
	number: number,
	choices: QuizReplyChoice[]
): Promise<Response> {
	return api.app.request(`/api/quizzes/${QUIZ}/feedback-run/questions/${number}`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify({ choices })
	});
}

async function finishFeedback(api: TestApi, cookie: string): Promise<Response> {
	return api.app.request(`/api/quizzes/${QUIZ}/feedback-run/finish`, {
		method: 'POST',
		headers: { cookie }
	});
}

async function listFor(api: TestApi, cookie: string): Promise<QuizSummary> {
	const response = await api.app.request('/api/quizzes', { headers: { cookie } });
	expect(response.status).toBe(200);
	const body = (await response.json()) as { quizzes: QuizSummary[] };
	return body.quizzes[0];
}

function feedbackRunRow(api: TestApi, accountId: number) {
	return api.db
		.select()
		.from(feedbackRuns)
		.where(
			and(eq(feedbackRuns.quizId, quizRow(api).id), eq(feedbackRuns.accountId, accountId))
		)
		.get();
}

function completedBlindRunId(api: TestApi, accountId: number): number {
	const row = api.db
		.select({ id: blindRuns.id })
		.from(blindRuns)
		.where(
			and(
				eq(blindRuns.quizId, quizRow(api).id),
				eq(blindRuns.accountId, accountId),
				eq(blindRuns.status, 'completed')
			)
		)
		.get();
	if (!row) throw new Error('Missing completed Blind Run');
	return row.id;
}

function snapshotNumbers(api: TestApi, runId: number): number[] {
	const rows = api.db
		.select({ number: quizQuestions.number })
		.from(feedbackRunQuestions)
		.innerJoin(quizQuestions, eq(quizQuestions.id, feedbackRunQuestions.questionId))
		.where(eq(feedbackRunQuestions.runId, runId))
		.orderBy(quizQuestions.number)
		.all();
	return rows.map((row) => row.number);
}

describe('Feedback Run over HTTP', () => {
	it('starts only after a Blind Result with failures and snapshots exactly those Questions', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8501);
		const accountId = accountIdFor(api, 8501);

		const earlyStart = await startFeedback(api, cookie);
		expect(earlyStart.status).toBe(409);
		expect(await earlyStart.json()).toEqual({ error: 'feedback-unavailable' });

		const earlyRead = await readFeedback(api, cookie);
		expect(earlyRead.status).toBe(404);
		expect(await earlyRead.json()).toEqual({ error: 'run-not-found' });

		expect(await completeBlindRun(api, cookie, [2, 4])).toEqual({
			correct: 2,
			failed: 2,
			total: 4
		});
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 50,
			feedback: { available: true, status: 'none', answered: 0, total: 0 }
		});

		const started = await startFeedback(api, cookie);
		expect(started.status).toBe(200);
		const run = (await started.json()) as QuizFeedbackRunView;
		expect(run).toMatchObject({
			code: QUIZ,
			name: 'Sample General History',
			status: 'incomplete',
			answered: 0,
			total: 2,
			replies: {},
			reveals: {}
		});
		expect(run.questions.map((question) => question.number)).toEqual([2, 4]);
		expect(run.questions[0].slots.map((slot) => slot.position)).toEqual([1, 2]);
		expect(run.questions[0].slots[0].options).toHaveLength(4);
		expect(run.questions[1].options).toHaveLength(4);
		for (const question of run.questions) {
			expect(question).not.toHaveProperty('isCorrect');
		}
		for (const options of run.questions.flatMap((question) => [
			...question.options,
			...question.slots.flatMap((slot) => slot.options)
		])) {
			expect(options).not.toHaveProperty('isCorrect');
			expect(options).not.toHaveProperty('correct');
		}

		const stored = feedbackRunRow(api, accountId)!;
		expect(stored.blindRunId).toBe(completedBlindRunId(api, accountId));
		expect(snapshotNumbers(api, stored.id)).toEqual([2, 4]);

		const resumed = await startFeedback(api, cookie);
		expect(resumed.status).toBe(200);
		expect(await resumed.json()).toEqual(run);
		expect(
			api.db.select().from(feedbackRuns).where(eq(feedbackRuns.accountId, accountId)).all()
		).toHaveLength(1);
		api.close();
	});

	it('prunes reset Questions from a Feedback Run and deletes it when empty', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8508);
		const accountId = accountIdFor(api, 8508);
		await completeBlindRun(api, cookie, [2, 4]);

		const started = await startFeedback(api, cookie);
		expect(started.status).toBe(200);
		const run = (await started.json()) as QuizFeedbackRunView;
		expect(run.questions.map((question) => question.number)).toEqual([2, 4]);
		expect((await writeFeedbackReply(api, cookie, 2, choicesFor(api, 2, true))).status).toBe(200);

		const pruned = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		const q2 = pruned.questions.find((question) => question.number === 2)!;
		if (q2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		q2.slots[1].answer = '1,105';
		persistQuiz({ db: api.db, quiz: pruned });

		const afterPrune = await readFeedback(api, cookie);
		expect(afterPrune.status).toBe(200);
		const prunedRun = (await afterPrune.json()) as QuizFeedbackRunView;
		expect(prunedRun.questions.map((question) => question.number)).toEqual([4]);
		expect(prunedRun).toMatchObject({
			status: 'incomplete',
			answered: 0,
			total: 1,
			replies: {},
			reveals: {}
		});
		expect(
			api.db
				.select()
				.from(feedbackReplyChoices)
				.where(eq(feedbackReplyChoices.runId, feedbackRunRow(api, accountId)!.id))
				.all()
		).toEqual([]);

		const emptied = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		const emptiedQ2 = emptied.questions.find((question) => question.number === 2)!;
		if (emptiedQ2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		emptiedQ2.slots[1].answer = '1,105';
		const emptiedQ4 = emptied.questions.find((question) => question.number === 4)!;
		if (emptiedQ4.kind !== 'choice') throw new Error('Expected choice Question 4');
		emptiedQ4.choice.answer = '25';
		persistQuiz({ db: api.db, quiz: emptied });

		expect(feedbackRunRow(api, accountId)).toBeUndefined();
		const gone = await readFeedback(api, cookie);
		expect(gone.status).toBe(404);
		expect(await gone.json()).toEqual({ error: 'run-not-found' });
		api.close();
	});

	it('refuses to start after a perfect Blind Result', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8502);

		expect(await completeBlindRun(api, cookie)).toEqual({ correct: 4, failed: 0, total: 4 });

		const started = await startFeedback(api, cookie);
		expect(started.status).toBe(409);
		expect(await started.json()).toEqual({ error: 'feedback-unavailable' });
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 100,
			feedback: { available: false, status: 'none', answered: 0, total: 0 }
		});
		api.close();
	});

	it('locks each reply once written and reveals right/wrong per Slot', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8503);
		await completeBlindRun(api, cookie, [2, 4]);

		const started = await startFeedback(api, cookie);
		expect(started.status).toBe(200);

		const unknownQuestion = await writeFeedbackReply(api, cookie, 1, choicesFor(api, 1, true));
		expect(unknownQuestion.status).toBe(404);
		expect(await unknownQuestion.json()).toEqual({ error: 'question-not-found' });

		const missingSlot = await writeFeedbackReply(
			api,
			cookie,
			2,
			choicesFor(api, 2, true).slice(0, 1)
		);
		expect(missingSlot.status).toBe(400);
		expect(await missingSlot.json()).toEqual({ error: 'invalid-reply' });

		const unknownOption = await writeFeedbackReply(api, cookie, 2, [
			{ slot: 1, optionId: 999999 },
			choicesFor(api, 2, true)[1]
		]);
		expect(unknownOption.status).toBe(400);
		expect(await unknownOption.json()).toEqual({ error: 'invalid-reply' });

		const mixed = choicesFor(api, 2, true);
		mixed[1] = choicesFor(api, 2, false)[1];
		const written = await writeFeedbackReply(api, cookie, 2, mixed);
		expect(written.status).toBe(200);
		const afterSlotted = (await written.json()) as QuizFeedbackRunView;
		expect(afterSlotted.answered).toBe(1);
		expect(afterSlotted.replies['2']).toEqual(mixed);
		expect(afterSlotted.reveals['2'].correct).toBe(false);
		expect(afterSlotted.reveals['2'].choices[0]).toEqual({
			slot: 1,
			correct: true,
			correctOptionId: null
		});
		const question2 = questionAt(api, 2);
		const secondSlotOption = optionFor(api, question2.id, slotsOf(api, question2.id)[1].id, true);
		expect(afterSlotted.reveals['2'].choices[1]).toEqual({
			slot: 2,
			correct: false,
			correctOptionId: secondSlotOption.id
		});

		const duplicate = await writeFeedbackReply(api, cookie, 2, choicesFor(api, 2, true));
		expect(duplicate.status).toBe(409);
		expect(await duplicate.json()).toEqual({ error: 'reply-locked' });

		const wholeWrong = await writeFeedbackReply(api, cookie, 4, choicesFor(api, 4, false));
		expect(wholeWrong.status).toBe(200);
		const afterWhole = (await wholeWrong.json()) as QuizFeedbackRunView;
		expect(afterWhole.reveals['4']).toEqual({
			correct: false,
			choices: [
				{
					slot: null,
					correct: false,
					correctOptionId: optionFor(api, questionAt(api, 4).id, null, true).id
				}
			]
		});

		const resumed = await readFeedback(api, cookie);
		expect(resumed.status).toBe(200);
		expect(await resumed.json()).toEqual(afterWhole);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 50,
			feedback: { available: true, status: 'incomplete', answered: 2, total: 2 }
		});
		expect(
			api.db
				.select()
				.from(feedbackReplyChoices)
				.where(eq(feedbackReplyChoices.runId, feedbackRunRow(api, accountIdFor(api, 8503))!.id))
				.all()
		).toHaveLength(3);
		api.close();
	});

	it('finishes a fully answered pass, keeps the Rating, and starts fresh over the same failures', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8504);
		const accountId = accountIdFor(api, 8504);
		await completeBlindRun(api, cookie, [2, 4]);

		const started = await startFeedback(api, cookie);
		expect(started.status).toBe(200);

		const unfinished = await finishFeedback(api, cookie);
		expect(unfinished.status).toBe(409);
		expect(await unfinished.json()).toEqual({ error: 'run-incomplete' });

		const firstReply = await writeFeedbackReply(api, cookie, 2, choicesFor(api, 2, true));
		expect(firstReply.status).toBe(200);
		const secondReply = await writeFeedbackReply(api, cookie, 4, choicesFor(api, 4, false));
		expect(secondReply.status).toBe(200);

		const finished = await finishFeedback(api, cookie);
		expect(finished.status).toBe(200);
		expect(await finished.json()).toEqual({ correct: 1, failed: 1, total: 2 });

		const stored = feedbackRunRow(api, accountId)!;
		expect(stored.status).toBe('completed');
		expect(stored.completedAt).toBe(api.config.now());
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 50,
			feedback: { available: true, status: 'completed', answered: 2, total: 2 }
		});
		expect(
			api.db
				.select()
				.from(blindRuns)
				.where(and(eq(blindRuns.quizId, quizRow(api).id), eq(blindRuns.accountId, accountId)))
				.all()
		).toHaveLength(1);

		const again = await finishFeedback(api, cookie);
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'run-completed' });

		const locked = await writeFeedbackReply(api, cookie, 2, choicesFor(api, 2, true));
		expect(locked.status).toBe(409);
		expect(await locked.json()).toEqual({ error: 'run-completed' });

		const fresh = await startFeedback(api, cookie);
		expect(fresh.status).toBe(200);
		const freshRun = (await fresh.json()) as QuizFeedbackRunView;
		expect(freshRun).toMatchObject({
			status: 'incomplete',
			answered: 0,
			total: 2,
			replies: {},
			reveals: {}
		});
		expect(freshRun.questions.map((question) => question.number)).toEqual([2, 4]);

		const freshStored = feedbackRunRow(api, accountId)!;
		expect(freshStored.id).not.toBe(stored.id);
		expect(
			api.db
				.select()
				.from(feedbackReplyChoices)
				.where(eq(feedbackReplyChoices.runId, stored.id))
				.all()
		).toEqual([]);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 50,
			feedback: { available: true, status: 'incomplete', answered: 0, total: 2 }
		});
		api.close();
	});

	it('keeps Feedback through a Blind retry and deletes it when the new Blind Run completes', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8505);
		const accountId = accountIdFor(api, 8505);
		await completeBlindRun(api, cookie, [2, 4]);

		const started = await startFeedback(api, cookie);
		expect(started.status).toBe(200);
		const feedbackId = feedbackRunRow(api, accountId)!.id;
		expect((await writeFeedbackReply(api, cookie, 2, choicesFor(api, 2, true))).status).toBe(
			200
		);

		const retry = await api.app.request(`/api/quizzes/${QUIZ}/blind-run`, {
			method: 'POST',
			headers: { cookie }
		});
		expect(retry.status).toBe(200);

		// The retry's first reply deletes the old Blind Result.
		expect((await writeBlindReply(api, cookie, 1, choicesFor(api, 1, true))).status).toBe(200);
		expect(feedbackRunRow(api, accountId)!.blindRunId).toBeNull();
		expect(await listFor(api, cookie)).toMatchObject({
			rating: null,
			blind: { status: 'incomplete', answered: 1, total: 4 },
			feedback: { available: true, status: 'incomplete', answered: 1, total: 2 }
		});

		// Resuming is allowed even while no completed Blind Result exists.
		const resumed = await startFeedback(api, cookie);
		expect(resumed.status).toBe(200);
		const resumedRun = (await resumed.json()) as QuizFeedbackRunView;
		expect(resumedRun).toMatchObject({
			status: 'incomplete',
			answered: 1,
			total: 2,
			replies: { '2': choicesFor(api, 2, true) }
		});
		expect(resumedRun.reveals['2'].correct).toBe(true);

		for (const question of questionsOf(api).slice(1)) {
			expect(
				(await writeBlindReply(api, cookie, question.number, choicesFor(api, question.number, true)))
					.status
			).toBe(200);
		}
		const finished = await api.app.request(`/api/quizzes/${QUIZ}/blind-run/finish`, {
			method: 'POST',
			headers: { cookie }
		});
		expect(finished.status).toBe(200);
		expect(await finished.json()).toEqual({ correct: 4, failed: 0, total: 4 });

		expect(
			api.db.select().from(feedbackRuns).where(eq(feedbackRuns.accountId, accountId)).all()
		).toEqual([]);
		expect(
			api.db
				.select()
				.from(feedbackReplyChoices)
				.where(eq(feedbackReplyChoices.runId, feedbackId))
				.all()
		).toEqual([]);
		expect(
			api.db
				.select()
				.from(feedbackRunQuestions)
				.where(eq(feedbackRunQuestions.runId, feedbackId))
				.all()
		).toEqual([]);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 100,
			feedback: { available: false, status: 'none', answered: 0, total: 0 }
		});

		const gone = await readFeedback(api, cookie);
		expect(gone.status).toBe(404);
		expect(await gone.json()).toEqual({ error: 'run-not-found' });
		api.close();
	});

	it('requires the grouped learner session and reports unknown Quizzes', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);

		for (const init of [
			{ method: 'GET' },
			{ method: 'POST' },
			{ method: 'POST', path: 'finish' },
			{ method: 'PUT', path: 'questions/2' }
		]) {
			const path = init.path ?? '';
			const response = await api.app.request(
				`/api/quizzes/${QUIZ}/feedback-run${path ? `/${path}` : ''}`,
				{ method: init.method }
			);
			expect(response.status).toBe(401);
			expect(await response.json()).toEqual({ error: 'unauthorized' });
		}

		const cookie = await cookieForLearner(api, 8506);
		const unknown = await api.app.request('/api/quizzes/no-such-quiz/feedback-run', {
			method: 'POST',
			headers: { cookie }
		});
		expect(unknown.status).toBe(404);
		expect(await unknown.json()).toEqual({ error: 'quiz-not-found' });

		await onboardLearner(api, { telegramId: 8507, firstName: 'Mei', group: 'B' });
		const { cookie: ungroupedCookie } = await signIn(api, {
			telegramId: 8507,
			firstName: 'Mei'
		});
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8507))
			.run();

		const grouped = await api.app.request(`/api/quizzes/${QUIZ}/feedback-run`, {
			method: 'POST',
			headers: { cookie: ungroupedCookie }
		});
		expect(grouped.status).toBe(403);
		expect(await grouped.json()).toEqual({ error: 'group-required' });
		api.close();
	});
});
