import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
	AdminQuizDetail,
	AdminQuizLearnerDetail,
	AdminQuizLearnerRow,
	AdminQuizListResponse,
	AdminQuizNameSaveResponse,
	QuizBlindRunView,
	QuizFeedbackRunView
} from '@susanin/shared';
import {
	accounts,
	blindDontKnows,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizzes
} from '../src/db/schema';
import { parseQuiz } from '../src/quiz/format';
import { persistQuiz } from '../src/quiz/persist';
import { loadStoredQuestions } from '../src/quiz-runs';
import { cookieForLearner, createTestApi, onboardLearner, signIn, type TestApi } from './helpers';

const ADMIN_TELEGRAM_ID = 8601;
const LEARNER_TELEGRAM_ID = 8602;
const FIXTURE = fileURLToPath(new URL('./fixtures/quiz.yaml', import.meta.url));
const QUIZ_CODE = 'sample-general-history';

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

function fixtureWithTrailColourQuestion() {
	const quiz = parseQuiz(readFileSync(FIXTURE, 'utf8'));
	quiz.questions.push({
		kind: 'choice',
		number: 5,
		text: 'What is the invented Sample Trail colour?',
		choice: {
			answer: 'teal',
			distractors: ['amber', 'violet', 'scarlet'],
			multiItem: false
		}
	});
	return quiz;
}

function createAdminApi(): TestApi {
	const api = createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
	seedFixtureQuiz(api);
	return api;
}

async function adminCookie(api: TestApi): Promise<string> {
	await onboardLearner(api, {
		telegramId: ADMIN_TELEGRAM_ID,
		firstName: 'Niko',
		group: 'A'
	});
	const { cookie } = await signIn(api, { telegramId: ADMIN_TELEGRAM_ID, firstName: 'Niko' });
	return cookie;
}

async function readList(api: TestApi, cookie: string): Promise<AdminQuizListResponse> {
	const response = await api.app.request('/api/admin/quizzes', { headers: { cookie } });
	expect(response.status).toBe(200);
	return (await response.json()) as AdminQuizListResponse;
}

async function readDetail(
	api: TestApi,
	cookie: string,
	code = QUIZ_CODE
): Promise<AdminQuizDetail> {
	const response = await api.app.request(`/api/admin/quizzes/${code}`, {
		headers: { cookie }
	});
	expect(response.status).toBe(200);
	return (await response.json()) as AdminQuizDetail;
}

async function saveName(
	api: TestApi,
	cookie: string,
	body: unknown,
	code = QUIZ_CODE
): Promise<Response> {
	return api.app.request(`/api/admin/quizzes/${code}`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

function replySnapshot(api: TestApi) {
	return {
		blindRuns: api.db.select().from(blindRuns).all(),
		blindReplies: api.db.select().from(blindReplyChoices).all(),
		blindDontKnows: api.db.select().from(blindDontKnows).all(),
		feedbackRuns: api.db.select().from(feedbackRuns).all(),
		feedbackQuestions: api.db.select().from(feedbackRunQuestions).all(),
		feedbackReplies: api.db.select().from(feedbackReplyChoices).all()
	};
}

type StoredQuestion = ReturnType<typeof loadStoredQuestions>[number];
type StoredOption = StoredQuestion['wholeOptions'][number];
type BlindOutcome = 'right' | 'wrong' | 'dontKnow';
type FeedbackOutcome = 'right' | 'wrong' | 'unanswered' | Record<number, boolean>;

type ChosenOption = {
	slotId: number | null;
	slotPosition: number | null;
	optionId: number;
};

function quizId(api: TestApi, code = QUIZ_CODE): number {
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

function storedQuestion(api: TestApi, number: number): StoredQuestion {
	const question = loadStoredQuestions(api.db, quizId(api)).find(
		(candidate) => candidate.number === number
	);
	if (!question) throw new Error(`Missing Question ${number}`);
	return question;
}

function chooseOption(options: readonly StoredOption[], correct: boolean): StoredOption {
	const option = options.find((candidate) => candidate.isCorrect === correct);
	if (!option) throw new Error(`Missing ${correct ? 'correct' : 'wrong'} Option`);
	return option;
}

function chosenOptions(question: StoredQuestion, correct: boolean): ChosenOption[] {
	if (question.slots.length === 0) {
		return [
			{
				slotId: null,
				slotPosition: null,
				optionId: chooseOption(question.wholeOptions, correct).id
			}
		];
	}

	return question.slots.map((slot) => ({
		slotId: slot.id,
		slotPosition: slot.position,
		optionId: chooseOption(slot.options, correct).id
	}));
}

function replyChoicesFor(
	question: StoredQuestion,
	correct: boolean
): Array<{ slotId: number | null; optionId: number }> {
	return chosenOptions(question, correct).map(({ slotId, optionId }) => ({ slotId, optionId }));
}

function httpReplyBody(
	question: StoredQuestion,
	correct: boolean
): { choices: Array<{ slot: number | null; optionId: number }> } {
	return {
		choices: chosenOptions(question, correct).map(({ slotPosition, optionId }) => ({
			slot: slotPosition,
			optionId
		}))
	};
}

function addBlindRun(
	api: TestApi,
	input: { telegramId: number; status: 'incomplete' | 'completed'; startedAt?: number }
): number {
	const startedAt = input.startedAt ?? 10;
	const run = api.db
		.insert(blindRuns)
		.values({
			quizId: quizId(api),
			accountId: accountIdFor(api, input.telegramId),
			status: input.status,
			startedAt,
			completedAt: input.status === 'completed' ? startedAt + 10 : null
		})
		.returning({ id: blindRuns.id })
		.get();
	if (!run) throw new Error('Could not insert Blind Run');
	return run.id;
}

function recordBlindReplies(
	api: TestApi,
	runId: number,
	results: Record<number, BlindOutcome>
): void {
	for (const [number, result] of Object.entries(results)) {
		const question = storedQuestion(api, Number(number));
		if (result === 'dontKnow') {
			api.db.insert(blindDontKnows).values({ runId, questionId: question.id }).run();
			continue;
		}

		for (const choice of replyChoicesFor(question, result === 'right')) {
			api.db
				.insert(blindReplyChoices)
				.values({ runId, questionId: question.id, ...choice })
				.run();
		}
	}
}

function seedCompletedBlindRun(
	api: TestApi,
	telegramId: number,
	results: Record<number, BlindOutcome>,
	startedAt = 10
): number {
	const runId = addBlindRun(api, { telegramId, status: 'completed', startedAt });
	recordBlindReplies(api, runId, results);
	return runId;
}

function seedOpenBlindRun(
	api: TestApi,
	telegramId: number,
	results: Record<number, BlindOutcome>,
	startedAt = 10
): number {
	const runId = addBlindRun(api, { telegramId, status: 'incomplete', startedAt });
	recordBlindReplies(api, runId, results);
	return runId;
}

/** Records one multi-Slot Question's replies with right or wrong per Slot position. */
function recordBlindSlotChoices(
	api: TestApi,
	runId: number,
	number: number,
	correctBySlot: Record<number, boolean>
): void {
	const question = storedQuestion(api, number);
	for (const slot of question.slots) {
		const correct = correctBySlot[slot.position];
		if (correct === undefined) continue;
		const option = chooseOption(slot.options, correct);
		api.db
			.insert(blindReplyChoices)
			.values({ runId, questionId: question.id, slotId: slot.id, optionId: option.id })
			.run();
	}
}

function seedFeedbackRun(
	api: TestApi,
	input: {
		telegramId: number;
		results: Record<number, FeedbackOutcome>;
		status?: 'incomplete' | 'completed';
		startedAt?: number;
		completedAt?: number;
	}
): number {
	const status = input.status ?? 'incomplete';
	const startedAt = input.startedAt ?? 30;
	const run = api.db
		.insert(feedbackRuns)
		.values({
			quizId: quizId(api),
			accountId: accountIdFor(api, input.telegramId),
			blindRunId: null,
			status,
			startedAt,
			completedAt: status === 'completed' ? (input.completedAt ?? startedAt + 10) : null
		})
		.returning({ id: feedbackRuns.id })
		.get();
	if (!run) throw new Error('Could not insert Feedback Run');

	for (const [number, result] of Object.entries(input.results)) {
		const question = storedQuestion(api, Number(number));
		api.db
			.insert(feedbackRunQuestions)
			.values({ runId: run.id, questionId: question.id })
			.run();
		if (result === 'unanswered') continue;

		if (typeof result === 'object') {
			for (const slot of question.slots) {
				const correct = result[slot.position];
				if (correct === undefined) continue;
				const option = chooseOption(slot.options, correct);
				api.db
					.insert(feedbackReplyChoices)
					.values({
						runId: run.id,
						questionId: question.id,
						slotId: slot.id,
						optionId: option.id
					})
					.run();
			}
			continue;
		}

		for (const choice of replyChoicesFor(question, result === 'right')) {
			api.db
				.insert(feedbackReplyChoices)
				.values({ runId: run.id, questionId: question.id, ...choice })
				.run();
		}
	}

	return run.id;
}

function rosterRow(detail: AdminQuizDetail, telegramId: number): AdminQuizLearnerRow {
	const row = detail.roster.find((learner) => learner.telegramId === telegramId);
	expect(row, `roster row for ${telegramId}`).toBeDefined();
	return row!;
}

/**
 * Completes a Blind Run with one answered Question and three Don't knows, then
 * writes one Feedback reply, exercising the real learner API endpoints.
 */
async function seedLearnerActivity(api: TestApi): Promise<void> {
	const cookie = await cookieForLearner(api, LEARNER_TELEGRAM_ID, 'A', 'Mei');
	const headers = { cookie, 'content-type': 'application/json' };

	const started = await api.app.request(`/api/quizzes/${QUIZ_CODE}/blind-run`, {
		method: 'POST',
		headers: { cookie }
	});
	expect(started.status).toBe(200);
	const run = (await started.json()) as QuizBlindRunView;
	const first = run.questions.find((question) => question.number === 1);
	expect(first).toBeDefined();
	const optionId = first!.slots[0].options[0].id;

	const answered = await api.app.request(`/api/quizzes/${QUIZ_CODE}/blind-run/questions/1`, {
		method: 'PUT',
		headers,
		body: JSON.stringify({ choices: [{ slot: 1, optionId }] })
	});
	expect(answered.status).toBe(200);

	for (const number of [2, 3, 4]) {
		const marked = await api.app.request(
			`/api/quizzes/${QUIZ_CODE}/blind-run/questions/${number}`,
			{
				method: 'PUT',
				headers,
				body: JSON.stringify({ dontKnow: true })
			}
		);
		expect(marked.status).toBe(200);
	}

	const finished = await api.app.request(`/api/quizzes/${QUIZ_CODE}/blind-run/finish`, {
		method: 'POST',
		headers: { cookie }
	});
	expect(finished.status).toBe(200);

	const feedbackStarted = await api.app.request(`/api/quizzes/${QUIZ_CODE}/feedback-run`, {
		method: 'POST',
		headers: { cookie }
	});
	expect(feedbackStarted.status).toBe(200);
	const feedback = (await feedbackStarted.json()) as QuizFeedbackRunView;
	const question = feedback.questions[0];
	expect(question).toBeDefined();
	const choices =
		question.slots.length === 0
			? [{ slot: null, optionId: question.options[0].id }]
			: question.slots.map((slot) => ({
					slot: slot.position,
					optionId: slot.options[0].id
				}));

	const feedbackReply = await api.app.request(
		`/api/quizzes/${QUIZ_CODE}/feedback-run/questions/${question.number}`,
		{
			method: 'PUT',
			headers,
			body: JSON.stringify({ choices })
		}
	);
	expect(feedbackReply.status).toBe(200);
}

describe('admin Quiz list and detail over HTTP', () => {
	it('lists every installed Quiz with code, display name and admin-touched state', async () => {
		const api = createAdminApi();
		seedSecondQuiz(api);
		const cookie = await adminCookie(api);

		const list = await readList(api, cookie);

		expect(list.quizzes).toEqual([
			{ code: 'another-quiz', name: 'Another Invented Quiz', adminTouched: false },
			{ code: QUIZ_CODE, name: 'Sample General History', adminTouched: false }
		]);
		api.close();
	});

	it('returns the Quiz overview with its read-only Questions and Slot shape', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		const detail = await readDetail(api, cookie);

		expect(detail.quiz).toEqual({
			code: QUIZ_CODE,
			name: 'Sample General History',
			adminTouched: false
		});
		expect(detail.questions.map((question) => question.number)).toEqual([1, 2, 3, 4]);
		expect(detail.questions.find((question) => question.number === 1)?.slots).toEqual([1]);
		expect(detail.questions.find((question) => question.number === 2)?.slots).toEqual([1, 2]);
		expect(detail.questions.find((question) => question.number === 3)?.slots).toEqual([]);
		expect(detail.questions.find((question) => question.number === 4)?.slots).toEqual([]);
		expect(detail.questions[0].text).toBe(
			'In what year was the invented Treaty of Sample Bay signed?'
		);
		api.close();
	});

	it('returns 404 for a missing Quiz detail', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		const response = await api.app.request('/api/admin/quizzes/no-such-quiz', {
			headers: { cookie }
		});

		expect(response.status).toBe(404);
		api.close();
	});
});

describe('saving a Quiz display name', () => {
	it('saves the trimmed display name, sets admin_touched and returns the updated Quiz', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		const response = await saveName(api, cookie, { name: '  Revised General History  ' });

		expect(response.status).toBe(200);
		expect((await response.json()) as AdminQuizNameSaveResponse).toEqual({
			ok: true,
			quiz: {
				code: QUIZ_CODE,
				name: 'Revised General History',
				adminTouched: true
			}
		});

		const detail = await readDetail(api, cookie);
		expect(detail.quiz).toEqual({
			code: QUIZ_CODE,
			name: 'Revised General History',
			adminTouched: true
		});
		expect((await readList(api, cookie)).quizzes).toEqual([
			{ code: QUIZ_CODE, name: 'Revised General History', adminTouched: true }
		]);
		api.close();
	});

	it('sets admin_touched on a no-op save and leaves every Blind and Feedback reply untouched', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await seedLearnerActivity(api);
		const before = replySnapshot(api);

		const response = await saveName(api, cookie, { name: 'Sample General History' });

		expect(response.status).toBe(200);
		expect(((await response.json()) as AdminQuizNameSaveResponse).quiz.adminTouched).toBe(true);
		expect(replySnapshot(api)).toEqual(before);
		expect((await readDetail(api, cookie)).quiz).toEqual({
			code: QUIZ_CODE,
			name: 'Sample General History',
			adminTouched: true
		});
		api.close();
	});

	it('rejects an empty, whitespace-only or non-string name and writes nothing', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const before = await readDetail(api, cookie);

		const bodies: unknown[] = [
			{},
			{ name: '' },
			{ name: '   ' },
			{ name: 42 },
			{ name: 'x'.repeat(201) }
		];
		for (const body of bodies) {
			const response = await saveName(api, cookie, body);
			expect(response.status, JSON.stringify(body)).toBe(400);
		}

		expect(await readDetail(api, cookie)).toEqual(before);
		api.close();
	});

	it('returns 404 when saving the name of a missing Quiz', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		const response = await saveName(api, cookie, { name: 'No such Quiz' }, 'no-such-quiz');

		expect(response.status).toBe(404);
		api.close();
	});

	it('never marks admin_touched through learner activity', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await seedLearnerActivity(api);

		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(false);
		expect((await readList(api, cookie)).quizzes[0].adminTouched).toBe(false);
		api.close();
	});
});

describe('admin Quiz detail learner roster', () => {
	it('lists every grouped learner, including not-started learners, and excludes ungrouped accounts', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'B' });
		await onboardLearner(api, { telegramId: 8603, firstName: 'Arjun', group: 'C' });
		await onboardLearner(api, { telegramId: 8604, firstName: 'Una', group: 'A' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8604))
			.run();

		const detail = await readDetail(api, cookie);

		expect(detail.roster).toEqual([
			{
				telegramId: 8603,
				displayName: 'Arjun',
				group: 'C',
				rating: null,
				blindResult: null,
				openBlindRun: null,
				feedbackRun: null
			},
			{
				telegramId: LEARNER_TELEGRAM_ID,
				displayName: 'Mei',
				group: 'B',
				rating: null,
				blindResult: null,
				openBlindRun: null,
				feedbackRun: null
			},
			{
				telegramId: ADMIN_TELEGRAM_ID,
				displayName: 'Niko',
				group: 'A',
				rating: null,
				blindResult: null,
				openBlindRun: null,
				feedbackRun: null
			}
		]);
		api.close();
	});

	it("counts the latest completed Blind Result right, wrong and Don't know, with Don't know failed in the Rating", async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'wrong',
			4: 'dontKnow'
		});

		const detail = await readDetail(api, cookie);
		const mei = rosterRow(detail, LEARNER_TELEGRAM_ID);

		expect(mei).toMatchObject({
			rating: 50,
			blindResult: { right: 2, failed: 2, total: 4 },
			openBlindRun: null,
			feedbackRun: null
		});
		api.close();
	});

	it('reports the current open Blind Run progress and counts Don\'t know as answered', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedOpenBlindRun(api, LEARNER_TELEGRAM_ID, { 1: 'right', 2: 'dontKnow' });

		const detail = await readDetail(api, cookie);
		const mei = rosterRow(detail, LEARNER_TELEGRAM_ID);

		expect(mei).toMatchObject({
			rating: null,
			blindResult: null,
			openBlindRun: { answered: 2, total: 4 },
			feedbackRun: null
		});
		api.close();
	});

	it('reports Feedback Run right, wrong and total counters without changing Rating', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		await onboardLearner(api, { telegramId: 8603, firstName: 'Arjun', group: 'B' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'wrong'
		});
		seedCompletedBlindRun(api, 8603, { 1: 'right', 2: 'right', 3: 'right', 4: 'wrong' });
		seedFeedbackRun(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			results: { 4: 'right' },
			status: 'completed'
		});
		seedFeedbackRun(api, { telegramId: 8603, results: { 4: 'wrong' } });

		const detail = await readDetail(api, cookie);

		expect(rosterRow(detail, LEARNER_TELEGRAM_ID)).toMatchObject({
			rating: 75,
			blindResult: { right: 3, failed: 1, total: 4 },
			feedbackRun: { right: 1, wrong: 0, total: 1 }
		});
		expect(rosterRow(detail, 8603)).toMatchObject({
			rating: 75,
			blindResult: { right: 3, failed: 1, total: 4 },
			feedbackRun: { right: 0, wrong: 1, total: 1 }
		});
		api.close();
	});

	it('counts reset and newly added Questions as unanswered in the Blind Result and Rating', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'wrong'
		});

		const changed = fixtureWithTrailColourQuestion();
		const q2 = changed.questions.find((question) => question.number === 2);
		if (!q2 || q2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		q2.slots[1].answer = '1,105';
		persistQuiz({ db: api.db, quiz: changed });

		const detail = await readDetail(api, cookie);
		const mei = rosterRow(detail, LEARNER_TELEGRAM_ID);

		expect(mei).toMatchObject({
			rating: 40,
			blindResult: { right: 2, failed: 1, total: 5 },
			openBlindRun: { answered: 3, total: 5 },
			feedbackRun: null
		});
		api.close();
	});

	it('returns only the latest runs and no attempt history', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learnerCookie = await cookieForLearner(
			api,
			LEARNER_TELEGRAM_ID,
			'A',
			'Mei'
		);
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});
		expect(rosterRow(await readDetail(api, cookie), LEARNER_TELEGRAM_ID).rating).toBe(100);

		const started = await api.app.request(`/api/quizzes/${QUIZ_CODE}/blind-run`, {
			method: 'POST',
			headers: { cookie: learnerCookie }
		});
		expect(started.status).toBe(200);

		const question = storedQuestion(api, 1);
		const replied = await api.app.request(
			`/api/quizzes/${QUIZ_CODE}/blind-run/questions/1`,
			{
				method: 'PUT',
				headers: { cookie: learnerCookie, 'content-type': 'application/json' },
				body: JSON.stringify(httpReplyBody(question, false))
			}
		);
		expect(replied.status).toBe(200);

		const detail = await readDetail(api, cookie);
		const mei = rosterRow(detail, LEARNER_TELEGRAM_ID);
		expect(mei).toMatchObject({
			rating: null,
			blindResult: null,
			openBlindRun: { answered: 1, total: 4 },
			feedbackRun: null
		});
		expect(Object.keys(detail).sort()).toEqual(['questions', 'quiz', 'roster']);
		expect(Object.keys(mei).sort()).toEqual([
			'blindResult',
			'displayName',
			'feedbackRun',
			'group',
			'openBlindRun',
			'rating',
			'telegramId'
		]);
		api.close();
	});
});

async function readLearnerDetail(
	api: TestApi,
	cookie: string,
	telegramId: number | string,
	code = QUIZ_CODE
): Promise<Response> {
	return api.app.request(`/api/admin/quizzes/${code}/learners/${telegramId}`, {
		headers: { cookie }
	});
}

async function learnerDetail(
	api: TestApi,
	cookie: string,
	telegramId: number,
	code = QUIZ_CODE
): Promise<AdminQuizLearnerDetail> {
	const response = await readLearnerDetail(api, cookie, telegramId, code);
	expect(response.status).toBe(200);
	return (await response.json()) as AdminQuizLearnerDetail;
}

describe("one learner's Quiz stats detail over HTTP", () => {
	it('returns the three blocks with per-Slot marks, timestamps and chosen and correct Option texts', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });

		const q2 = storedQuestion(api, 2);
		const q2WrongSlot1 = chooseOption(q2.slots[0].options, false).text;
		const q2WrongText = chooseOption(q2.slots[1].options, false).text;
		const q3 = storedQuestion(api, 3);
		const q3CorrectText = chooseOption(q3.wholeOptions, true).text;
		const q3WrongText = chooseOption(q3.wholeOptions, false).text;
		const q4 = storedQuestion(api, 4);
		const q4CorrectText = chooseOption(q4.wholeOptions, true).text;

		const completedRun = addBlindRun(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			status: 'completed',
			startedAt: 10
		});
		recordBlindReplies(api, completedRun, { 1: 'right', 3: 'wrong', 4: 'dontKnow' });
		recordBlindSlotChoices(api, completedRun, 2, { 1: true, 2: false });

		seedOpenBlindRun(api, LEARNER_TELEGRAM_ID, { 1: 'right', 2: 'dontKnow' }, 100);
		seedFeedbackRun(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			results: { 2: { 1: false, 2: true }, 3: 'right', 4: 'unanswered' },
			status: 'completed',
			startedAt: 200,
			completedAt: 210
		});

		const detail = await learnerDetail(api, cookie, LEARNER_TELEGRAM_ID);

		expect(detail.quiz).toEqual({
			code: QUIZ_CODE,
			name: 'Sample General History',
			adminTouched: false
		});
		expect(detail.learner).toEqual({
			telegramId: LEARNER_TELEGRAM_ID,
			displayName: 'Mei',
			group: 'A'
		});
		expect(Object.keys(detail).sort()).toEqual([
			'blindResult',
			'feedbackRun',
			'learner',
			'openBlindRun',
			'quiz'
		]);

		expect(detail.blindResult).toEqual({
			right: 1,
			failed: 3,
			total: 4,
			rating: 25,
			startedAt: 10,
			completedAt: 20,
			questions: [
				{
					number: 1,
					text: 'In what year was the invented Treaty of Sample Bay signed?',
					status: 'right',
					startedAt: 10,
					completedAt: 20,
					slots: [
						{
							slot: 1,
							chosenOption: '1888',
							correctAnswer: '1888',
							mark: 'right'
						}
					]
				},
				{
					number: 2,
					text: q2.text,
					status: 'wrong',
					startedAt: 10,
					completedAt: 20,
					slots: [
						{
							slot: 1,
							chosenOption: 'the south',
							correctAnswer: 'the south',
							mark: 'right'
						},
						{
							slot: 2,
							chosenOption: q2WrongText,
							correctAnswer: '1,104',
							mark: 'wrong'
						}
					]
				},
				{
					number: 3,
					text: q3.text,
					status: 'wrong',
					startedAt: 10,
					completedAt: 20,
					slots: [
						{
							slot: null,
							chosenOption: q3WrongText,
							correctAnswer: q3CorrectText,
							mark: 'wrong'
						}
					]
				},
				{
					number: 4,
					text: q4.text,
					status: 'dont-know',
					startedAt: 10,
					completedAt: 20,
					slots: [
						{
							slot: null,
							chosenOption: null,
							correctAnswer: q4CorrectText,
							mark: 'wrong'
						}
					]
				}
			]
		});

		expect(detail.openBlindRun).toEqual({
			answered: 2,
			total: 4,
			startedAt: 100,
			questions: [
				{
					number: 1,
					text: 'In what year was the invented Treaty of Sample Bay signed?',
					status: 'answered',
					dontKnow: false,
					choices: [{ slot: 1, text: '1888' }]
				},
				{
					number: 2,
					text: q2.text,
					status: 'answered',
					dontKnow: true,
					choices: []
				},
				{
					number: 3,
					text: q3.text,
					status: 'unanswered',
					dontKnow: false,
					choices: []
				},
				{
					number: 4,
					text: q4.text,
					status: 'unanswered',
					dontKnow: false,
					choices: []
				}
			]
		});

		const openJson = JSON.stringify(detail.openBlindRun);
		expect(Object.keys(detail.openBlindRun!.questions[0]).sort()).toEqual([
			'choices',
			'dontKnow',
			'number',
			'status',
			'text'
		]);
		expect(Object.keys(detail.openBlindRun!.questions[0].choices[0]).sort()).toEqual([
			'slot',
			'text'
		]);
		expect(openJson).not.toContain(q3CorrectText);
		expect(openJson).not.toContain('1,104');
		expect(openJson).not.toContain('"correct');
		expect(openJson).not.toContain('"mark"');

		expect(detail.feedbackRun).toEqual({
			right: 1,
			wrong: 1,
			total: 3,
			startedAt: 200,
			completedAt: 210,
			questions: [
				{
					number: 2,
					text: q2.text,
					status: 'wrong',
					slots: [
						{
							slot: 1,
							chosenOption: q2WrongSlot1,
							correctAnswer: 'the south',
							mark: 'wrong'
						},
						{
							slot: 2,
							chosenOption: '1,104',
							correctAnswer: '1,104',
							mark: 'right'
						}
					]
				},
				{
					number: 3,
					text: q3.text,
					status: 'right',
					slots: [
						{
							slot: null,
							chosenOption: q3CorrectText,
							correctAnswer: q3CorrectText,
							mark: 'right'
						}
					]
				},
				{
					number: 4,
					text: q4.text,
					status: 'unanswered',
					slots: [
						{
							slot: null,
							chosenOption: null,
							correctAnswer: q4CorrectText,
							mark: 'unanswered'
						}
					]
				}
			]
		});

		expect(detail.blindResult?.rating).toBe(25);
		api.close();
	});

	it('shows reset and added Questions as unanswered after content changes', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'wrong'
		});

		const changed = fixtureWithTrailColourQuestion();
		const q2 = changed.questions.find((question) => question.number === 2);
		if (!q2 || q2.kind !== 'slots') throw new Error('Expected slotted Question 2');
		q2.slots[1].answer = '1,105';
		persistQuiz({ db: api.db, quiz: changed });

		const detail = await learnerDetail(api, cookie, LEARNER_TELEGRAM_ID);
		const result = detail.blindResult;
		expect(result).toMatchObject({
			right: 2,
			failed: 1,
			total: 5,
			rating: 40,
			startedAt: 10,
			completedAt: 20
		});
		expect(result?.questions.map((question) => question.number)).toEqual([1, 2, 3, 4, 5]);
		expect(result?.questions.find((question) => question.number === 2)).toEqual({
			number: 2,
			text: 'The invented Sample Harbour lies at {1} of Example Island and covers {2} square kilometres.',
			status: 'unanswered',
			startedAt: 10,
			completedAt: 20,
			slots: [
				{
					slot: 1,
					chosenOption: null,
					correctAnswer: 'the south',
					mark: 'unanswered'
				},
				{
					slot: 2,
					chosenOption: null,
					correctAnswer: '1,105',
					mark: 'unanswered'
				}
			]
		});
		expect(result?.questions.find((question) => question.number === 5)).toEqual({
			number: 5,
			text: 'What is the invented Sample Trail colour?',
			status: 'unanswered',
			startedAt: 10,
			completedAt: 20,
			slots: [
				{
					slot: null,
					chosenOption: null,
					correctAnswer: 'teal',
					mark: 'unanswered'
				}
			]
		});
		expect(detail.openBlindRun?.answered).toBe(3);
		expect(detail.openBlindRun?.total).toBe(5);
		const q2Open = detail.openBlindRun?.questions.find((question) => question.number === 2);
		expect(q2Open).toMatchObject({ status: 'unanswered', choices: [] });
		const q5Open = detail.openBlindRun?.questions.find((question) => question.number === 5);
		expect(q5Open).toMatchObject({ status: 'unanswered', choices: [] });
		api.close();
	});

	it('keeps Rating derived from the latest completed Blind Result when Feedback changes', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learnerCookie = await cookieForLearner(
			api,
			LEARNER_TELEGRAM_ID,
			'A',
			'Mei'
		);
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'wrong'
		});

		const before = await learnerDetail(api, cookie, LEARNER_TELEGRAM_ID);
		expect(before.blindResult?.rating).toBe(75);
		expect(before.feedbackRun).toBeNull();

		const feedbackStarted = await api.app.request(`/api/quizzes/${QUIZ_CODE}/feedback-run`, {
			method: 'POST',
			headers: { cookie: learnerCookie }
		});
		expect(feedbackStarted.status).toBe(200);
		const feedback = (await feedbackStarted.json()) as QuizFeedbackRunView;
		expect(feedback.questions.map((question) => question.number)).toEqual([4]);

		const question4 = storedQuestion(api, 4);
		const replied = await api.app.request(
			`/api/quizzes/${QUIZ_CODE}/feedback-run/questions/4`,
			{
				method: 'PUT',
				headers: { cookie: learnerCookie, 'content-type': 'application/json' },
				body: JSON.stringify(httpReplyBody(question4, true))
			}
		);
		expect(replied.status).toBe(200);

		const after = await learnerDetail(api, cookie, LEARNER_TELEGRAM_ID);
		expect(after.blindResult).toEqual(before.blindResult);
		expect(after.blindResult?.rating).toBe(75);
		expect(after.feedbackRun).toMatchObject({
			right: 1,
			wrong: 0,
			total: 1
		});
		expect(after.feedbackRun?.questions[0]).toMatchObject({
			number: 4,
			status: 'right'
		});
		api.close();
	});

	it('returns 404 for a missing Quiz, missing learner or ungrouped account', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		await onboardLearner(api, { telegramId: 8603, firstName: 'Una', group: 'A' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8603))
			.run();

		expect((await readLearnerDetail(api, cookie, LEARNER_TELEGRAM_ID, 'no-such-quiz')).status).toBe(
			404
		);
		expect((await readLearnerDetail(api, cookie, 999999)).status).toBe(404);
		expect((await readLearnerDetail(api, cookie, 8603)).status).toBe(404);
		expect((await readLearnerDetail(api, cookie, 'not-a-number')).status).toBe(404);
		api.close();
	});
});

describe('admin Quiz routes require an admin', () => {
	it('returns 401 without a session and 403 for a non-admin', async () => {
		const api = createAdminApi();
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID, 'A');
		const routes = [
			{ method: 'GET', path: '/api/admin/quizzes' },
			{ method: 'GET', path: `/api/admin/quizzes/${QUIZ_CODE}` },
			{
				method: 'GET',
				path: `/api/admin/quizzes/${QUIZ_CODE}/learners/${LEARNER_TELEGRAM_ID}`
			},
			{ method: 'PUT', path: `/api/admin/quizzes/${QUIZ_CODE}`, body: { name: 'Hijacked' } }
		];

		for (const route of routes) {
			const headers: Record<string, string> = {};
			if (route.body !== undefined) headers['content-type'] = 'application/json';
			const body = route.body === undefined ? undefined : JSON.stringify(route.body);

			const asLearner = await api.app.request(route.path, {
				method: route.method,
				headers: { ...headers, cookie: learner },
				body
			});
			expect(asLearner.status, `${route.method} ${route.path} as learner`).toBe(403);

			const anonymous = await api.app.request(route.path, {
				method: route.method,
				headers,
				body
			});
			expect(anonymous.status, `${route.method} ${route.path} unauthenticated`).toBe(401);
		}

		api.close();
	});
});
