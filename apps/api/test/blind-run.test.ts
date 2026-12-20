import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
	QuizBlindRunView,
	QuizReplyChoice,
	QuizRunView,
	QuizSummary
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
const QUIZ = 'sample-general-history';

function seedFixtureQuiz(api: TestApi): void {
	persistQuiz({ db: api.db, quiz: parseQuiz(readFileSync(FIXTURE, 'utf8')) });
}

function quizRow(api: TestApi, code = QUIZ) {
	const row = api.db.select().from(quizzes).where(eq(quizzes.code, code)).get();
	if (!row) throw new Error(`Missing Quiz ${code}`);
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

function optionFor(
	api: TestApi,
	questionId: number,
	slotId: number | null,
	correct: boolean
) {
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

async function startRun(
	api: TestApi,
	cookie: string,
	code = QUIZ
): Promise<{ response: Response; run: QuizBlindRunView }> {
	const response = await api.app.request(`/api/quizzes/${code}/blind-run`, {
		method: 'POST',
		headers: { cookie }
	});
	const run = (await response.json()) as QuizBlindRunView;
	return { response, run };
}

async function readRun(api: TestApi, cookie: string, code = QUIZ): Promise<Response> {
	return api.app.request(`/api/quizzes/${code}/blind-run`, { headers: { cookie } });
}

async function writeReply(
	api: TestApi,
	cookie: string,
	number: number,
	choices: QuizReplyChoice[],
	code = QUIZ
): Promise<Response> {
	return api.app.request(`/api/quizzes/${code}/blind-run/questions/${number}`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify({ choices })
	});
}

async function markDontKnow(
	api: TestApi,
	cookie: string,
	number: number,
	code = QUIZ
): Promise<Response> {
	return api.app.request(`/api/quizzes/${code}/blind-run/questions/${number}`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify({ dontKnow: true })
	});
}

async function restartRun(api: TestApi, cookie: string, code = QUIZ): Promise<Response> {
	return api.app.request(`/api/quizzes/${code}/blind-run/restart`, {
		method: 'POST',
		headers: { cookie }
	});
}

async function finishRun(api: TestApi, cookie: string, code = QUIZ): Promise<Response> {
	return api.app.request(`/api/quizzes/${code}/blind-run/finish`, {
		method: 'POST',
		headers: { cookie }
	});
}

async function answerEveryQuestion(
	api: TestApi,
	cookie: string,
	failed: number[] = []
): Promise<QuizRunView> {
	const { run } = await startRun(api, cookie);
	for (const question of questionsOf(api)) {
		const response = await writeReply(
			api,
			cookie,
			question.number,
			choicesFor(api, question.number, !failed.includes(question.number))
		);
		expect(response.status).toBe(200);
	}
	return run;
}

async function listFor(api: TestApi, cookie: string): Promise<QuizSummary> {
	const response = await api.app.request('/api/quizzes', { headers: { cookie } });
	expect(response.status).toBe(200);
	const body = (await response.json()) as { quizzes: QuizSummary[] };
	return body.quizzes[0];
}

/** Guards the Blind contract: no payload may carry which Options are correct. */
function expectNoCorrectnessFlags(value: unknown): void {
	if (Array.isArray(value)) {
		for (const item of value) expectNoCorrectnessFlags(item);
		return;
	}
	if (!value || typeof value !== 'object') return;

	for (const [key, nested] of Object.entries(value)) {
		expect(key).not.toBe('isCorrect');
		expect(key).not.toBe('correct');
		expectNoCorrectnessFlags(nested);
	}
}

function completedRuns(api: TestApi, accountId: number) {
	return api.db
		.select()
		.from(blindRuns)
		.where(
			and(
				eq(blindRuns.quizId, quizRow(api).id),
				eq(blindRuns.accountId, accountId),
				eq(blindRuns.status, 'completed')
			)
		)
		.all();
}

describe('Blind Run over HTTP', () => {
	it('starts idempotently with every Question, its Slots and stable Options, never correctness', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8401);
		const accountId = accountIdFor(api, 8401);

		const first = await startRun(api, cookie);
		expect(first.response.status).toBe(200);
		expect(first.run).toMatchObject({
			code: QUIZ,
			name: 'Sample General History',
			status: 'incomplete',
			answered: 0,
			total: 4,
			replies: {}
		});
		expect(first.run.questions.map((question) => question.number)).toEqual([1, 2, 3, 4]);
		expect(first.run.questions[1].slots.map((slot) => slot.position)).toEqual([1, 2]);
		expect(first.run.questions[1].slots[0].options).toHaveLength(4);
		expect(first.run.questions[2].slots).toEqual([]);
		expect(first.run.questions[2].options).toHaveLength(4);
		expect(first.run.questions[3].options).toHaveLength(4);
		expect(first.run.dontKnow).toEqual([]);
		expectNoCorrectnessFlags(first.run);

		const second = await startRun(api, cookie);
		expect(second.run).toEqual(first.run);
		expect(
			api.db
				.select()
				.from(blindRuns)
				.where(eq(blindRuns.accountId, accountId))
				.all()
		).toHaveLength(1);

		const stored = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.accountId, accountId))
			.get()!;
		expect(stored.startedAt).toBe(api.config.now());

		expect(await listFor(api, cookie)).toMatchObject({
			rating: null,
			blind: { status: 'none', answered: 0, total: 4 }
		});
		api.close();
	});

	it('reads the current run and refuses to read before one starts', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8402);

		const missing = await readRun(api, cookie);
		expect(missing.status).toBe(404);
		expect(await missing.json()).toEqual({ error: 'run-not-found' });

		const { run } = await startRun(api, cookie);
		const response = await readRun(api, cookie);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(run);
		api.close();
	});

	it('resumes unfinished replies instead of resetting them', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8403);

		await startRun(api, cookie);
		const written = await writeReply(api, cookie, 1, choicesFor(api, 1, true));
		expect(written.status).toBe(200);

		const { run } = await startRun(api, cookie);
		expect(run.answered).toBe(1);
		expect(run.replies['1']).toEqual(choicesFor(api, 1, true));
		api.close();
	});

	it('keeps replies by Option id through text and Distractor edits, then drops a reset Question', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8411);

		await startRun(api, cookie);
		const chosenWrong = choicesFor(api, 1, false);
		expect((await writeReply(api, cookie, 1, chosenWrong)).status).toBe(200);
		const chosenSlotted = choicesFor(api, 2, true);
		expect((await writeReply(api, cookie, 2, chosenSlotted)).status).toBe(200);

		const edited = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		const q1 = edited.questions.find((question) => question.number === 1)!;
		if (q1.kind !== 'shorthand') throw new Error('Expected shorthand Question 1');
		q1.text = 'Edited: in what year was the invented Treaty of Sample Bay signed?';
		q1.distractors = ['1849', '1869', '1909'];
		const q2 = edited.questions.find((question) => question.number === 2)!;
		if (q2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		q2.text = 'Edited harbour text {1} and {2}.';
		q2.slots[0].distractors[0] = 'the far north';
		persistQuiz({ db: api.db, quiz: edited });

		const editedRead = await readRun(api, cookie);
		expect(editedRead.status).toBe(200);
		const editedRun = (await editedRead.json()) as QuizRunView;
		expect(editedRun.replies['1']).toEqual(chosenWrong);
		expect(editedRun.replies['2']).toEqual(chosenSlotted);
		const editedQ1 = editedRun.questions.find((question) => question.number === 1)!;
		expect(editedQ1.text).toBe(
			'Edited: in what year was the invented Treaty of Sample Bay signed?'
		);
		expect(editedQ1.slots[0].options.map((option) => option.id)).toEqual(
			optionsOf(api, questionAt(api, 1).id, slotsOf(api, questionAt(api, 1).id)[0].id).map(
				(option) => option.id
			)
		);
		expect(
			editedQ1.slots[0].options.find((option) => option.id === chosenWrong[0].optionId)?.text
		).toBe('1849');

		const reset = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		const resetQ2 = reset.questions.find((question) => question.number === 2)!;
		if (resetQ2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		resetQ2.slots[1].answer = '1,105';
		persistQuiz({ db: api.db, quiz: reset });

		const resetRead = await readRun(api, cookie);
		expect(resetRead.status).toBe(200);
		const resetRun = (await resetRead.json()) as QuizRunView;
		expect(resetRun.answered).toBe(1);
		expect(resetRun.replies['1']).toEqual(chosenWrong);
		expect(resetRun.replies['2']).toBeUndefined();
		api.close();
	});

	it('accepts one Option per Slot, one whole answer, and upserts while incomplete', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8404);

		await startRun(api, cookie);
		const slotted = await writeReply(api, cookie, 2, choicesFor(api, 2, true));
		expect(slotted.status).toBe(200);
		const slottedRun = (await slotted.json()) as QuizRunView;
		expect(slottedRun.answered).toBe(1);
		expect(slottedRun.replies['2']).toEqual(choicesFor(api, 2, true));

		const changed = choicesFor(api, 2, true);
		changed[0] = choicesFor(api, 2, false)[0];
		const upsert = await writeReply(api, cookie, 2, changed);
		expect(upsert.status).toBe(200);
		const upsertRun = (await upsert.json()) as QuizRunView;
		expect(upsertRun.answered).toBe(1);
		expect(upsertRun.replies['2']).toEqual(changed);

		const whole = await writeReply(api, cookie, 3, choicesFor(api, 3, true));
		expect(whole.status).toBe(200);
		const wholeRun = (await whole.json()) as QuizRunView;
		expect(wholeRun.answered).toBe(2);
		expect(wholeRun.replies['3']).toEqual([
			{ slot: null, optionId: choicesFor(api, 3, true)[0].optionId }
		]);
		expectNoCorrectnessFlags(wholeRun);

		expect(await listFor(api, cookie)).toMatchObject({
			rating: null,
			blind: { status: 'incomplete', answered: 2, total: 4 }
		});
		api.close();
	});

	it("records Don't know on single-Slot, multi-Slot and Slot-less Questions and resumes the markers", async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8414);
		const accountId = accountIdFor(api, 8414);

		await startRun(api, cookie);
		const storedRun = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.accountId, accountId))
			.get()!;
		const multiSlot = questionAt(api, 2);
		const firstSlot = slotsOf(api, multiSlot.id)[0];
		api.db
			.insert(blindReplyChoices)
			.values({
				runId: storedRun.id,
				questionId: multiSlot.id,
				slotId: firstSlot.id,
				optionId: optionsOf(api, multiSlot.id, firstSlot.id)[0].id
			})
			.run();

		const singleSlot = await markDontKnow(api, cookie, 1);
		expect(singleSlot.status).toBe(200);
		const afterSingle = (await singleSlot.json()) as QuizBlindRunView;
		expect(afterSingle).toMatchObject({ answered: 1, dontKnow: [1] });
		expect(afterSingle.replies['1']).toBeUndefined();

		const multi = await markDontKnow(api, cookie, 2);
		expect(multi.status).toBe(200);
		const afterMulti = (await multi.json()) as QuizBlindRunView;
		expect(afterMulti).toMatchObject({ answered: 2, dontKnow: [1, 2] });
		expect(afterMulti.replies['2']).toBeUndefined();
		expect(
			api.db
				.select()
				.from(blindReplyChoices)
				.where(
					and(
						eq(blindReplyChoices.runId, storedRun.id),
						eq(blindReplyChoices.questionId, multiSlot.id)
					)
				)
				.all()
		).toEqual([]);

		const slotLess = await markDontKnow(api, cookie, 3);
		expect(slotLess.status).toBe(200);
		const afterSlotLess = (await slotLess.json()) as QuizBlindRunView;
		expect(afterSlotLess).toMatchObject({ answered: 3, dontKnow: [1, 2, 3] });
		expect(afterSlotLess.replies['3']).toBeUndefined();
		expectNoCorrectnessFlags(afterSlotLess);

		const resumed = await readRun(api, cookie);
		expect(resumed.status).toBe(200);
		expect((await resumed.json()) as QuizBlindRunView).toEqual(afterSlotLess);
		expect(
			api.db
				.select()
				.from(blindDontKnows)
				.where(eq(blindDontKnows.runId, storedRun.id))
				.all()
		).toHaveLength(3);
		api.close();
	});

	it("replaces a Don't know marker with a complete answer and marks the Question again", async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8415);

		await startRun(api, cookie);
		expect((await markDontKnow(api, cookie, 1)).status).toBe(200);

		const answered = await writeReply(api, cookie, 1, choicesFor(api, 1, true));
		expect(answered.status).toBe(200);
		const afterAnswer = (await answered.json()) as QuizBlindRunView;
		expect(afterAnswer.dontKnow).toEqual([]);
		expect(afterAnswer.replies['1']).toEqual(choicesFor(api, 1, true));
		expect(api.db.select().from(blindDontKnows).all()).toEqual([]);

		const remarked = await markDontKnow(api, cookie, 1);
		expect(remarked.status).toBe(200);
		const afterRemark = (await remarked.json()) as QuizBlindRunView;
		expect(afterRemark).toMatchObject({ answered: 1, dontKnow: [1] });
		expect(afterRemark.replies['1']).toBeUndefined();
		expect(api.db.select().from(blindReplyChoices).all()).toEqual([]);

		const repeated = await markDontKnow(api, cookie, 1);
		expect(repeated.status).toBe(200);
		expect((await repeated.json()) as QuizBlindRunView).toMatchObject({
			answered: 1,
			dontKnow: [1]
		});
		api.close();
	});

	it("finishes marked Questions as failed, rates them not right and seeds Feedback with them", async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8416);

		await startRun(api, cookie);
		expect((await markDontKnow(api, cookie, 1)).status).toBe(200);
		expect((await markDontKnow(api, cookie, 4)).status).toBe(200);
		for (const number of [2, 3]) {
			const response = await writeReply(api, cookie, number, choicesFor(api, number, true));
			expect(response.status).toBe(200);
		}

		const finished = await finishRun(api, cookie);
		expect(finished.status).toBe(200);
		const counts = (await finished.json()) as Record<string, unknown>;
		expect(counts).toEqual({ correct: 2, failed: 2, total: 4 });
		expect(counts).not.toHaveProperty('dontKnow');

		expect(await listFor(api, cookie)).toMatchObject({
			rating: 50,
			blind: { status: 'completed', answered: 4, total: 4 },
			feedback: { available: true, status: 'none', answered: 0, total: 0 }
		});

		const feedback = await api.app.request(`/api/quizzes/${QUIZ}/feedback-run`, {
			method: 'POST',
			headers: { cookie }
		});
		expect(feedback.status).toBe(200);
		const feedbackRun = (await feedback.json()) as { total: number; questions: { number: number }[] };
		expect(feedbackRun.total).toBe(2);
		expect(feedbackRun.questions.map((question) => question.number)).toEqual([1, 4]);
		api.close();
	});

	it('refuses missing Slots, unknown or misplaced Options, unknown Questions and completed runs', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8405);
		await startRun(api, cookie);

		const missingSlot = await writeReply(api, cookie, 2, choicesFor(api, 2, true).slice(0, 1));
		expect(missingSlot.status).toBe(400);
		expect(await missingSlot.json()).toEqual({ error: 'invalid-reply' });

		const otherSlot = slotsOf(api, questionAt(api, 2).id)[1];
		const otherSlotOption = optionsOf(api, questionAt(api, 2).id, otherSlot.id)[0];
		const misplaced = await writeReply(api, cookie, 2, [
			{ slot: 1, optionId: otherSlotOption.id },
			choicesFor(api, 2, true)[1]
		]);
		expect(misplaced.status).toBe(400);
		expect(await misplaced.json()).toEqual({ error: 'invalid-reply' });

		const unknownOption = await writeReply(api, cookie, 2, [
			{ slot: 1, optionId: 999999 },
			choicesFor(api, 2, true)[1]
		]);
		expect(unknownOption.status).toBe(400);
		expect(await unknownOption.json()).toEqual({ error: 'invalid-reply' });

		const unknownQuestion = await writeReply(api, cookie, 99, choicesFor(api, 1, true));
		expect(unknownQuestion.status).toBe(404);
		expect(await unknownQuestion.json()).toEqual({ error: 'question-not-found' });

		const unknownQuiz = await api.app.request('/api/quizzes/no-such-quiz/blind-run', {
			method: 'POST',
			headers: { cookie }
		});
		expect(unknownQuiz.status).toBe(404);
		expect(await unknownQuiz.json()).toEqual({ error: 'quiz-not-found' });

		await writeReply(api, cookie, 1, choicesFor(api, 1, true));
		for (const question of questionsOf(api).slice(1)) {
			await writeReply(api, cookie, question.number, choicesFor(api, question.number, true));
		}
		expect((await finishRun(api, cookie)).status).toBe(200);

		const locked = await writeReply(api, cookie, 1, choicesFor(api, 1, true));
		expect(locked.status).toBe(409);
		expect(await locked.json()).toEqual({ error: 'run-completed' });
		api.close();
	});

	it('finishes only a fully answered run, returns counts only, and deletes Feedback', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8406);
		const accountId = accountIdFor(api, 8406);

		await startRun(api, cookie);
		await writeReply(api, cookie, 1, choicesFor(api, 1, true));
		const incomplete = await finishRun(api, cookie);
		expect(incomplete.status).toBe(409);
		expect(await incomplete.json()).toEqual({ error: 'run-incomplete' });

		const feedback = api.db
			.insert(feedbackRuns)
			.values({
				quizId: quizRow(api).id,
				accountId,
				blindRunId: null,
				status: 'incomplete',
				startedAt: 5
			})
			.returning({ id: feedbackRuns.id })
			.get()!;
		const firstQuestion = questionAt(api, 1);
		api.db
			.insert(feedbackRunQuestions)
			.values({ runId: feedback.id, questionId: firstQuestion.id })
			.run();
		api.db
			.insert(feedbackReplyChoices)
			.values({
				runId: feedback.id,
				questionId: firstQuestion.id,
				slotId: slotsOf(api, firstQuestion.id)[0].id,
				optionId: optionsOf(api, firstQuestion.id, slotsOf(api, firstQuestion.id)[0].id)[0].id
			})
			.run();

		for (const question of questionsOf(api).slice(1)) {
			const response = await writeReply(
				api,
				cookie,
				question.number,
				choicesFor(api, question.number, question.number !== 2)
			);
			expect(response.status).toBe(200);
		}

		const finished = await finishRun(api, cookie);
		expect(finished.status).toBe(200);
		const counts = (await finished.json()) as Record<string, unknown>;
		expect(counts).toEqual({ correct: 3, failed: 1, total: 4 });
		expect(counts).not.toHaveProperty('failedQuestions');

		const stored = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.accountId, accountId))
			.get()!;
		expect(stored.status).toBe('completed');
		expect(stored.completedAt).toBe(api.config.now());

		expect(
			api.db.select().from(feedbackRuns).where(eq(feedbackRuns.accountId, accountId)).all()
		).toEqual([]);
		expect(
			api.db
				.select()
				.from(feedbackReplyChoices)
				.where(eq(feedbackReplyChoices.runId, feedback.id))
				.all()
		).toEqual([]);

		expect(await listFor(api, cookie)).toMatchObject({
			rating: 75,
			blind: { status: 'completed', answered: 4, total: 4 }
		});

		const again = await finishRun(api, cookie);
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: 'run-completed' });
		api.close();
	});

	it('keeps the old Blind Result visible until a retry writes its first reply', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8407);
		const accountId = accountIdFor(api, 8407);

		await answerEveryQuestion(api, cookie, [4]);
		const completed = await finishRun(api, cookie);
		expect(await completed.json()).toEqual({ correct: 3, failed: 1, total: 4 });
		expect(completedRuns(api, accountId)).toHaveLength(1);

		const { run: retry } = await startRun(api, cookie);
		expect(retry.answered).toBe(0);
		expect(completedRuns(api, accountId)).toHaveLength(1);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 75,
			blind: { status: 'completed', answered: 4, total: 4 }
		});

		const firstReply = await writeReply(api, cookie, 1, choicesFor(api, 1, true));
		expect(firstReply.status).toBe(200);
		expect(completedRuns(api, accountId)).toEqual([]);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: null,
			blind: { status: 'incomplete', answered: 1, total: 4 }
		});

		for (const question of questionsOf(api).slice(1)) {
			await writeReply(api, cookie, question.number, choicesFor(api, question.number, true));
		}
		expect(await (await finishRun(api, cookie)).json()).toEqual({
			correct: 4,
			failed: 0,
			total: 4
		});
		expect(completedRuns(api, accountId)).toHaveLength(1);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 100,
			blind: { status: 'completed', answered: 4, total: 4 }
		});
		api.close();
	});

	it('loads the seeded continuation after a changed answer and replaces the result on finish', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8412);
		const accountId = accountIdFor(api, 8412);

		await answerEveryQuestion(api, cookie);
		expect(await (await finishRun(api, cookie)).json()).toEqual({
			correct: 4,
			failed: 0,
			total: 4
		});
		const [oldCompleted] = completedRuns(api, accountId);
		expect(oldCompleted.status).toBe('completed');

		const changed = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		const q2 = changed.questions.find((question) => question.number === 2)!;
		if (q2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		q2.slots[1].answer = '1,105';
		persistQuiz({ db: api.db, quiz: changed });

		expect(completedRuns(api, accountId)).toEqual([oldCompleted]);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 75,
			blind: { status: 'incomplete', answered: 3, total: 4 }
		});

		const loaded = await readRun(api, cookie);
		expect(loaded.status).toBe(200);
		const continuation = (await loaded.json()) as QuizRunView;
		expect(continuation).toMatchObject({ status: 'incomplete', answered: 3, total: 4 });
		expect(Object.keys(continuation.replies).sort()).toEqual(['1', '3', '4']);

		const resumed = await readRun(api, cookie);
		expect(resumed.status).toBe(200);
		expect((await resumed.json()) as QuizRunView).toEqual(continuation);

		const firstReply = await writeReply(api, cookie, 2, choicesFor(api, 2, true));
		expect(firstReply.status).toBe(200);
		expect(completedRuns(api, accountId)).toEqual([]);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: null,
			blind: { status: 'incomplete', answered: 4, total: 4 }
		});

		const finished = await finishRun(api, cookie);
		expect(finished.status).toBe(200);
		expect(await finished.json()).toEqual({ correct: 4, failed: 0, total: 4 });
		const [replacement] = completedRuns(api, accountId);
		expect(replacement.id).not.toBe(oldCompleted.id);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 100,
			blind: { status: 'completed', answered: 4, total: 4 }
		});
		api.close();
	});

	it('keeps a completed result that only lost Questions and needs no continuation', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8413);
		const accountId = accountIdFor(api, 8413);

		await answerEveryQuestion(api, cookie);
		expect(await (await finishRun(api, cookie)).json()).toEqual({
			correct: 4,
			failed: 0,
			total: 4
		});

		const reduced = parseQuiz(readFileSync(FIXTURE, 'utf8'));
		reduced.questions = reduced.questions.filter((question) => question.number !== 4);
		persistQuiz({ db: api.db, quiz: reduced });

		expect(
			api.db.select().from(blindRuns).where(eq(blindRuns.accountId, accountId)).all()
		).toHaveLength(1);
		expect(await listFor(api, cookie)).toMatchObject({
			rating: 100,
			blind: { status: 'completed', answered: 3, total: 3 }
		});

		const loaded = await readRun(api, cookie);
		expect(loaded.status).toBe(200);
		const completed = (await loaded.json()) as QuizRunView;
		expect(completed).toMatchObject({ status: 'completed', answered: 3, total: 3 });
		expect(completed.questions.map((question) => question.number)).toEqual([1, 2, 3]);
		expect(Object.keys(completed.replies).sort()).toEqual(['1', '2', '3']);
		api.close();
	});

	it('starts over without touching a completed Blind Result', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);
		const cookie = await cookieForLearner(api, 8408);
		const accountId = accountIdFor(api, 8408);

		await answerEveryQuestion(api, cookie);
		expect((await finishRun(api, cookie)).status).toBe(200);
		const completed = completedRuns(api, accountId);
		expect(completed).toHaveLength(1);

		await startRun(api, cookie);
		const restarted = await restartRun(api, cookie);
		expect(restarted.status).toBe(200);
		const run = (await restarted.json()) as QuizRunView;
		expect(run).toMatchObject({ status: 'incomplete', answered: 0, total: 4, replies: {} });
		expect(completedRuns(api, accountId)).toEqual(completed);

		const response = await writeReply(api, cookie, 1, choicesFor(api, 1, true));
		expect(response.status).toBe(200);
		const cleared = await restartRun(api, cookie);
		expect(cleared.status).toBe(200);
		const clearedRun = (await cleared.json()) as QuizRunView;
		expect(clearedRun.replies).toEqual({});
		expect(clearedRun.answered).toBe(0);
		api.close();
	});

	it('requires the grouped learner session on every Blind route', async () => {
		const api = createTestApi();
		seedFixtureQuiz(api);

		for (const init of [
			{ method: 'GET' },
			{ method: 'POST' },
			{ method: 'POST', path: 'finish' },
			{ method: 'POST', path: 'restart' },
			{ method: 'PUT', path: 'questions/1' }
		]) {
			const path = init.path ?? '';
			const response = await api.app.request(
				`/api/quizzes/${QUIZ}/blind-run${path ? `/${path}` : ''}`,
				{ method: init.method }
			);
			expect(response.status).toBe(401);
			expect(await response.json()).toEqual({ error: 'unauthorized' });
		}

		const ungrouped = await signIn(api, { telegramId: 8409, firstName: 'Mei' });
		expect(ungrouped.response.status).toBe(403);
		expect(await ungrouped.response.json()).toEqual({ error: 'onboarding-required' });

		await onboardLearner(api, { telegramId: 8410, firstName: 'Mei', group: 'B' });
		const { cookie } = await signIn(api, { telegramId: 8410, firstName: 'Mei' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8410))
			.run();

		const grouped = await api.app.request(`/api/quizzes/${QUIZ}/blind-run`, {
			method: 'POST',
			headers: { cookie }
		});
		expect(grouped.status).toBe(403);
		expect(await grouped.json()).toEqual({ error: 'group-required' });
		api.close();
	});
});
