import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
	AdminQuizDetail,
	AdminQuizLearnerDetail,
	AdminQuizLearnerRow,
	AdminQuizListResponse,
	AdminQuizNameSaveResponse,
	AdminQuizQuestionAnswer,
	AdminQuizQuestionEditor,
	AdminQuizQuestionSaveResponse,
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
	quizOptions,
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
type SlotOutcomes = Record<number, boolean>;
type BlindOutcome = 'right' | 'wrong' | 'dontKnow' | SlotOutcomes;
type FeedbackOutcome = 'right' | 'wrong' | 'unanswered' | SlotOutcomes;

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

function chosenOptions(question: StoredQuestion, correct: boolean | SlotOutcomes): ChosenOption[] {
	if (question.slots.length === 0) {
		if (typeof correct !== 'boolean') return [];
		return [
			{
				slotId: null,
				slotPosition: null,
				optionId: chooseOption(question.wholeOptions, correct).id
			}
		];
	}

	const choices: ChosenOption[] = [];
	for (const slot of question.slots) {
		const correctForSlot = typeof correct === 'boolean' ? correct : correct[slot.position];
		if (correctForSlot === undefined) continue;
		choices.push({
			slotId: slot.id,
			slotPosition: slot.position,
			optionId: chooseOption(slot.options, correctForSlot).id
		});
	}
	return choices;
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

		const correct = typeof result === 'object' ? result : result === 'right';
		for (const { slotId, optionId } of chosenOptions(question, correct)) {
			api.db
				.insert(blindReplyChoices)
				.values({ runId, questionId: question.id, slotId, optionId })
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
	let completedAt: number | null = null;
	if (status === 'completed') completedAt = input.completedAt ?? startedAt + 10;
	const run = api.db
		.insert(feedbackRuns)
		.values({
			quizId: quizId(api),
			accountId: accountIdFor(api, input.telegramId),
			blindRunId: null,
			status,
			startedAt,
			completedAt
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

		const correct = typeof result === 'object' ? result : result === 'right';
		for (const { slotId, optionId } of chosenOptions(question, correct)) {
			api.db
				.insert(feedbackReplyChoices)
				.values({ runId: run.id, questionId: question.id, slotId, optionId })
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
	it('lists every account, including not-started and ungrouped accounts, without Group fields', async () => {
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
				rating: null,
				blindResult: null,
				openBlindRun: null,
				feedbackRun: null
			},
			{
				telegramId: LEARNER_TELEGRAM_ID,
				displayName: 'Mei',
				rating: null,
				blindResult: null,
				openBlindRun: null,
				feedbackRun: null
			},
			{
				telegramId: ADMIN_TELEGRAM_ID,
				displayName: 'Niko',
				rating: null,
				blindResult: null,
				openBlindRun: null,
				feedbackRun: null
			},
			{
				telegramId: 8604,
				displayName: 'Una',
				rating: null,
				blindResult: null,
				openBlindRun: null,
				feedbackRun: null
			}
		]);
		for (const row of detail.roster) {
			expect(Object.keys(row).sort()).toEqual([
				'blindResult',
				'displayName',
				'feedbackRun',
				'openBlindRun',
				'rating',
				'telegramId'
			]);
		}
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
		recordBlindReplies(api, completedRun, {
			1: 'right',
			2: { 1: true, 2: false },
			3: 'wrong',
			4: 'dontKnow'
		});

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
			displayName: 'Mei'
		});
		expect(Object.keys(detail.learner).sort()).toEqual(['displayName', 'telegramId']);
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

	it('returns 404 for a missing Quiz, missing learner or invalid Telegram id, and still returns an ungrouped account', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		await onboardLearner(api, { telegramId: 8603, firstName: 'Una', group: 'A' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8603))
			.run();

		const ungrouped = await learnerDetail(api, cookie, 8603);
		expect(ungrouped.learner).toEqual({ telegramId: 8603, displayName: 'Una' });
		expect((await readLearnerDetail(api, cookie, LEARNER_TELEGRAM_ID, 'no-such-quiz')).status).toBe(
			404
		);
		expect((await readLearnerDetail(api, cookie, 999999)).status).toBe(404);
		expect((await readLearnerDetail(api, cookie, 'not-a-number')).status).toBe(404);
		api.close();
	});
});

async function readQuestionEditorResponse(
	api: TestApi,
	cookie: string,
	number: number | string,
	code = QUIZ_CODE
): Promise<Response> {
	return api.app.request(`/api/admin/quizzes/${code}/questions/${number}`, {
		headers: { cookie }
	});
}

async function questionEditor(
	api: TestApi,
	cookie: string,
	number: number,
	code = QUIZ_CODE
): Promise<AdminQuizQuestionEditor> {
	const response = await readQuestionEditorResponse(api, cookie, number, code);
	expect(response.status).toBe(200);
	return (await response.json()) as AdminQuizQuestionEditor;
}

async function saveQuestion(
	api: TestApi,
	cookie: string,
	number: number | string,
	body: unknown,
	code = QUIZ_CODE
): Promise<Response> {
	return api.app.request(`/api/admin/quizzes/${code}/questions/${number}`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

function questionAnswers(api: TestApi, number: number): AdminQuizQuestionAnswer[] {
	const question = storedQuestion(api, number);
	if (question.slots.length === 0) {
		const correct = chooseOption(question.wholeOptions, true);
		return [
			{
				slot: null,
				answer: correct.text,
				distractors: question.wholeOptions
					.filter((option) => !option.isCorrect)
					.map((option) => option.text)
			}
		];
	}
	return question.slots.map((slot) => ({
		slot: slot.position,
		answer: slot.answer,
		distractors: slot.options
			.filter((option) => !option.isCorrect)
			.map((option) => option.text)
	}));
}

function questionOptionIds(
	api: TestApi,
	number: number
): { slotIds: number[]; optionIds: number[] } {
	const question = storedQuestion(api, number);
	return {
		slotIds: question.slots.map((slot) => slot.id),
		optionIds: [
			...question.wholeOptions.map((option) => option.id),
			...question.slots.flatMap((slot) => slot.options.map((option) => option.id))
		]
	};
}

function replyChoiceKey(row: {
	questionId: number;
	slotId: number | null;
	optionId: number;
}): string {
	return `${row.questionId}:${row.slotId ?? 'whole'}:${row.optionId}`;
}

function replyChoiceKeys(
	rows: readonly { questionId: number; slotId: number | null; optionId: number }[]
): string[] {
	return rows.map(replyChoiceKey).sort();
}

describe('Question editor read over HTTP', () => {
	it('returns read-only Question identity, markers and shape with editable answers and Distractors', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		const q1 = await questionEditor(api, cookie, 1);
		expect(q1).toEqual({
			quizCode: QUIZ_CODE,
			number: 1,
			text: 'In what year was the invented Treaty of Sample Bay signed?',
			markers: [],
			shape: 'slotted',
			slotCount: 1,
			slots: [1],
			answers: questionAnswers(api, 1)
		});
		expect(q1.answers[0]?.answer).toBe('1888');
		expect(q1.answers[0]?.distractors).toHaveLength(3);

		const q2 = await questionEditor(api, cookie, 2);
		expect(q2).toMatchObject({
			quizCode: QUIZ_CODE,
			number: 2,
			text: 'The invented Sample Harbour lies at {1} of Example Island and covers {2} square kilometres.',
			markers: [1, 2],
			shape: 'slotted',
			slotCount: 2,
			slots: [1, 2],
			answers: questionAnswers(api, 2)
		});
		expect(q2.answers.map((answer) => answer.slot)).toEqual([1, 2]);
		expect(q2.answers.map((answer) => answer.answer)).toEqual(['the south', '1,104']);
		expect(q2.answers.every((answer) => answer.distractors.length === 3)).toBe(true);

		const q3 = await questionEditor(api, cookie, 3);
		expect(q3).toMatchObject({
			quizCode: QUIZ_CODE,
			number: 3,
			markers: [],
			shape: 'slot-less',
			slotCount: 0,
			slots: [],
			answers: questionAnswers(api, 3)
		});
		expect(q3.answers).toHaveLength(1);
		expect(q3.answers[0]?.slot).toBeNull();
		expect(q3.answers[0]?.answer).toContain('Count the bags');
		expect(q3.answers[0]?.distractors).toHaveLength(3);

		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(false);
		api.close();
	});

	it('returns 404 for a missing Quiz or Question', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		expect((await readQuestionEditorResponse(api, cookie, 1, 'no-such-quiz')).status).toBe(404);
		expect((await readQuestionEditorResponse(api, cookie, 999)).status).toBe(404);
		expect((await readQuestionEditorResponse(api, cookie, 'not-a-number')).status).toBe(404);
		api.close();
	});
});

describe('saving Question answers and Distractors', () => {
	it('sets admin_touched on a no-op save, reports zero reset replies and changes nothing', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});
		const beforeEditor = await questionEditor(api, cookie, 2);
		const beforeReplies = replySnapshot(api);
		const beforeIds = questionOptionIds(api, 2);

		const response = await saveQuestion(api, cookie, 2, { answers: beforeEditor.answers });

		expect(response.status).toBe(200);
		expect((await response.json()) as AdminQuizQuestionSaveResponse).toEqual({
			ok: true,
			question: beforeEditor,
			repliesReset: 0
		});
		expect(await questionEditor(api, cookie, 2)).toEqual(beforeEditor);
		expect(questionOptionIds(api, 2)).toEqual(beforeIds);
		expect(replySnapshot(api)).toEqual(beforeReplies);
		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(true);
		expect((await readList(api, cookie)).quizzes[0]?.adminTouched).toBe(true);
		api.close();
	});

	it('updates a Distractor Option row in place and keeps Option ids and every reply', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});
		seedFeedbackRun(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			results: { 2: 'right', 4: 'right' },
			status: 'completed'
		});

		const before = await questionEditor(api, cookie, 2);
		const beforeIds = questionOptionIds(api, 2);
		const beforeReplies = replySnapshot(api);
		const slotOneBefore = storedQuestion(api, 2).slots[0]!;
		const slotOneOptionIdsBefore = slotOneBefore.options.map((option) => option.id);
		const slotOneTextsBefore = slotOneBefore.options.map((option) => option.text);

		const answers = structuredClone(before.answers);
		const set = answers[1]!;
		const originalDistractors = set.distractors;
		const editedDistractors = [
			originalDistractors[0]!,
			originalDistractors[2]!,
			'1,105'
		];
		const replacedOption = storedQuestion(api, 2).slots[1]!.options
			.filter((option) => !option.isCorrect)
			.find((option) => option.text === originalDistractors[1])!;
		set.distractors = editedDistractors;

		const response = await saveQuestion(api, cookie, 2, { answers });

		expect(response.status).toBe(200);
		const saved = (await response.json()) as AdminQuizQuestionSaveResponse;
		expect(saved.ok).toBe(true);
		expect(saved.repliesReset).toBe(0);
		expect(await questionEditor(api, cookie, 2)).toEqual(saved.question);
		expect(saved.question.answers[1]?.answer).toBe('1,104');
		expect(saved.question.answers[1]?.distractors.slice().sort()).toEqual(
			[originalDistractors[0]!, originalDistractors[2]!, '1,105'].sort()
		);

		expect(questionOptionIds(api, 2)).toEqual(beforeIds);
		const after = storedQuestion(api, 2);
		expect(after.slots[0]!.options.map((option) => option.id)).toEqual(slotOneOptionIdsBefore);
		expect(after.slots[0]!.options.map((option) => option.text)).toEqual(slotOneTextsBefore);
		expect(after.slots[1]!.options.map((option) => option.id)).toEqual(
			beforeIds.optionIds.slice(4)
		);
		expect(
			api.db.select().from(quizOptions).where(eq(quizOptions.id, replacedOption.id)).get()
				?.text
		).toBe('1,105');
		expect(replySnapshot(api)).toEqual(beforeReplies);
		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(true);
		api.close();
	});

	it('rejects empty, duplicate or conflicting answers and Distractors and writes nothing', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});

		const q1 = await questionEditor(api, cookie, 1);
		const q2 = await questionEditor(api, cookie, 2);
		const q3 = await questionEditor(api, cookie, 3);
		const beforeReplies = replySnapshot(api);
		const q1Invalid = (mutate: (answer: AdminQuizQuestionAnswer) => void) => {
			const answers = structuredClone(q1.answers);
			mutate(answers[0]!);
			return { answers };
		};
		const q2Answers = structuredClone(q2.answers);
		const q3Answer = structuredClone(q3.answers[0]!);

		const cases: Array<{ number: number; body: unknown }> = [
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.answer = '';
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.answer = '   ';
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.distractors[0] = '';
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.distractors[0] = '   ';
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.distractors[1] = answer.distractors[0]!;
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.distractors[0] = answer.answer;
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.distractors.pop();
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					answer.distractors.push('extra');
				})
			},
			{
				number: 1,
				body: q1Invalid((answer) => {
					(answer as unknown as { answer: unknown }).answer = 42;
				})
			},
			{ number: 2, body: { answers: [q2Answers[0]!] } },
			{
				number: 2,
				body: {
					answers: [
						q2Answers[0]!,
						{ slot: 3, answer: 'three', distractors: ['one', 'two', 'four'] }
					]
				}
			},
			{
				number: 2,
				body: { answers: [{ ...q2Answers[0]!, slot: 3 }, q2Answers[1]!] }
			},
			{ number: 2, body: { answers: [q2Answers[1]!, q2Answers[0]!] } },
			{
				number: 2,
				body: { answers: [q2Answers[0]!, { ...q2Answers[1]!, slot: null }] }
			},
			{ number: 3, body: { answers: [{ ...q3Answer, slot: 1 }] } }
		];

		for (const { number, body } of cases) {
			const response = await saveQuestion(api, cookie, number, body);
			expect(response.status, JSON.stringify(body)).toBe(400);
			expect(await response.json()).toEqual({ error: 'invalid-question' });
		}

		expect(await questionEditor(api, cookie, 1)).toEqual(q1);
		expect(await questionEditor(api, cookie, 2)).toEqual(q2);
		expect(await questionEditor(api, cookie, 3)).toEqual(q3);
		expect(replySnapshot(api)).toEqual(beforeReplies);
		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(false);
		api.close();
	});

	it('refuses payloads that try to edit read-only Question fields', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});

		const before = await questionEditor(api, cookie, 2);
		const beforeReplies = replySnapshot(api);
		const editedAnswers = structuredClone(before.answers);
		editedAnswers[0]!.distractors[0] = 'Changed Distractor';
		const editedFirst = editedAnswers[0]!;

		const bodies: unknown[] = [
			{ answers: editedAnswers, text: 'Changed Question text' },
			{ answers: editedAnswers, markers: [1, 2, 3] },
			{ answers: editedAnswers, number: 99 },
			{ answers: editedAnswers, shape: 'slot-less' },
			{ answers: editedAnswers, slots: [1] },
			{ answers: editedAnswers, slotCount: 1 },
			{ answers: editedAnswers, quizCode: 'another-quiz' },
			{
				answers: [
					{ ...editedFirst, text: 'Changed Question text' },
					editedAnswers[1]!
				]
			},
			{ answers: [{ ...editedFirst, marker: 1 }, editedAnswers[1]!] },
			{ question: before }
		];

		for (const body of bodies) {
			const response = await saveQuestion(api, cookie, 2, body);
			expect(response.status, JSON.stringify(body)).toBe(400);
			expect(await response.json()).toEqual({ error: 'invalid-question' });
		}

		expect(await questionEditor(api, cookie, 2)).toEqual(before);
		expect(replySnapshot(api)).toEqual(beforeReplies);
		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(false);
		api.close();
	});

	it('returns 404 when the Quiz or Question does not exist', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const body = { answers: questionAnswers(api, 1) };

		expect((await saveQuestion(api, cookie, 1, body, 'no-such-quiz')).status).toBe(404);
		expect((await saveQuestion(api, cookie, 999, body)).status).toBe(404);
		expect((await saveQuestion(api, cookie, 'not-a-number', body)).status).toBe(404);
		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(false);
		api.close();
	});
});

describe('resetting replies on a changed correct answer', () => {
	it('resets only the changed Question, prunes Feedback snapshots and seeds continuations', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		await onboardLearner(api, { telegramId: 8603, firstName: 'Arjun', group: 'B' });

		const q2Before = storedQuestion(api, 2);
		const q1IdsBefore = questionOptionIds(api, 1);
		const q3IdsBefore = questionOptionIds(api, 3);
		const q4IdsBefore = questionOptionIds(api, 4);
		const meiCompletedId = seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});
		const meiFeedbackId = seedFeedbackRun(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			results: { 2: 'right', 4: 'right' },
			status: 'completed'
		});
		const arjunCompletedId = seedCompletedBlindRun(api, 8603, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});
		const arjunOpenId = seedOpenBlindRun(api, 8603, {
			1: 'right',
			2: 'dontKnow'
		});

		const meiCompletedBefore = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, meiCompletedId))
			.all();
		const meiSurvivingBefore = meiCompletedBefore.filter(
			(reply) => reply.questionId !== q2Before.id
		);
		const meiFeedbackQ4Before = api.db
			.select()
			.from(feedbackReplyChoices)
			.where(eq(feedbackReplyChoices.runId, meiFeedbackId))
			.all()
			.filter((reply) => reply.questionId !== q2Before.id);
		const arjunCompletedBefore = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, arjunCompletedId))
			.all();
		const arjunCompletedSurviving = arjunCompletedBefore.filter(
			(reply) => reply.questionId !== q2Before.id
		);
		const arjunOpenBefore = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, arjunOpenId))
			.all();
		const arjunOpenSurviving = arjunOpenBefore.filter(
			(reply) => reply.questionId !== q2Before.id
		);

		const editor = await questionEditor(api, cookie, 2);
		const answers = structuredClone(editor.answers);
		answers[1]!.answer = '1,105';
		const response = await saveQuestion(api, cookie, 2, { answers });

		expect(response.status).toBe(200);
		const saved = (await response.json()) as AdminQuizQuestionSaveResponse;
		expect(saved.repliesReset).toBe(7);
		expect(saved.question.answers.map((answer) => answer.answer)).toEqual([
			'the south',
			'1,105'
		]);
		expect(await questionEditor(api, cookie, 2)).toEqual(saved.question);

		const q2After = storedQuestion(api, 2);
		const q2IdsAfter = questionOptionIds(api, 2);
		expect(q2IdsAfter.slotIds).not.toEqual(q2Before.slots.map((slot) => slot.id));
		expect(q2IdsAfter.optionIds).not.toEqual([
			...q2Before.wholeOptions.map((option) => option.id),
			...q2Before.slots.flatMap((slot) => slot.options.map((option) => option.id))
		]);
		expect(q2After.slots.map((slot) => slot.answer)).toEqual(['the south', '1,105']);
		expect(questionOptionIds(api, 1)).toEqual(q1IdsBefore);
		expect(questionOptionIds(api, 3)).toEqual(q3IdsBefore);
		expect(questionOptionIds(api, 4)).toEqual(q4IdsBefore);
		expect((await readDetail(api, cookie)).quiz.adminTouched).toBe(true);

		const quizIdValue = quizId(api);
		const meiRuns = api.db
			.select()
			.from(blindRuns)
			.where(
				and(
					eq(blindRuns.quizId, quizIdValue),
					eq(blindRuns.accountId, accountIdFor(api, LEARNER_TELEGRAM_ID))
				)
			)
			.all();
		expect(meiRuns).toHaveLength(2);
		expect(meiRuns.find((run) => run.status === 'completed')).toMatchObject({
			id: meiCompletedId,
			status: 'completed',
			completedAt: 20
		});
		const meiContinuation = meiRuns.find((run) => run.status === 'incomplete')!;
		expect(meiContinuation.completedAt).toBeNull();
		expect(meiContinuation.startedAt).toBeGreaterThan(0);
		const meiCompletedAfter = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, meiCompletedId))
			.all();
		expect(replyChoiceKeys(meiCompletedAfter)).toEqual(replyChoiceKeys(meiSurvivingBefore));
		const meiContinuationReplies = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, meiContinuation.id))
			.all();
		expect(replyChoiceKeys(meiContinuationReplies)).toEqual(
			replyChoiceKeys(meiSurvivingBefore)
		);
		expect(meiContinuationReplies.some((reply) => reply.questionId === q2Before.id)).toBe(
			false
		);

		const meiFeedbackSnapshot = api.db
			.select()
			.from(feedbackRunQuestions)
			.where(eq(feedbackRunQuestions.runId, meiFeedbackId))
			.all();
		expect(meiFeedbackSnapshot.map((row) => row.questionId)).toEqual([
			storedQuestion(api, 4).id
		]);
		const meiFeedbackReplies = api.db
			.select()
			.from(feedbackReplyChoices)
			.where(eq(feedbackReplyChoices.runId, meiFeedbackId))
			.all();
		expect(replyChoiceKeys(meiFeedbackReplies)).toEqual(
			replyChoiceKeys(meiFeedbackQ4Before)
		);
		expect(
			api.db.select().from(feedbackRuns).where(eq(feedbackRuns.id, meiFeedbackId)).get()
		).toBeDefined();

		const arjunRuns = api.db
			.select()
			.from(blindRuns)
			.where(
				and(
					eq(blindRuns.quizId, quizIdValue),
					eq(blindRuns.accountId, accountIdFor(api, 8603))
				)
			)
			.all();
		expect(arjunRuns.map((run) => run.id).sort((left, right) => left - right)).toEqual(
			[arjunCompletedId, arjunOpenId].sort((left, right) => left - right)
		);
		const arjunCompletedAfter = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, arjunCompletedId))
			.all();
		expect(replyChoiceKeys(arjunCompletedAfter)).toEqual(
			replyChoiceKeys(arjunCompletedSurviving)
		);
		const arjunOpenAfter = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, arjunOpenId))
			.all();
		expect(replyChoiceKeys(arjunOpenAfter)).toEqual(replyChoiceKeys(arjunOpenSurviving));
		expect(
			api.db.select().from(blindDontKnows).where(eq(blindDontKnows.runId, arjunOpenId)).all()
		).toEqual([]);
		expect(
			api.db
				.select()
				.from(blindReplyChoices)
				.where(eq(blindReplyChoices.questionId, q2Before.id))
				.all()
		).toEqual([]);
		expect(
			api.db
				.select()
				.from(blindDontKnows)
				.where(eq(blindDontKnows.questionId, q2Before.id))
				.all()
		).toEqual([]);
		api.close();
	});

	it('removes a Feedback Run whose snapshot becomes empty on reset', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});
		const feedbackId = seedFeedbackRun(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			results: { 2: 'right' },
			status: 'completed'
		});

		const editor = await questionEditor(api, cookie, 2);
		const answers = structuredClone(editor.answers);
		answers[1]!.answer = '1,105';
		const response = await saveQuestion(api, cookie, 2, { answers });

		expect(response.status).toBe(200);
		expect(((await response.json()) as AdminQuizQuestionSaveResponse).repliesReset).toBe(4);
		expect(
			api.db.select().from(feedbackRuns).where(eq(feedbackRuns.id, feedbackId)).get()
		).toBeUndefined();
		expect(
			api.db
				.select()
				.from(feedbackRunQuestions)
				.where(eq(feedbackRunQuestions.runId, feedbackId))
				.all()
		).toEqual([]);
		expect(
			api.db
				.select()
				.from(feedbackReplyChoices)
				.where(eq(feedbackReplyChoices.runId, feedbackId))
				.all()
		).toEqual([]);
		const completedRun = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.accountId, accountIdFor(api, LEARNER_TELEGRAM_ID)))
			.all()
			.find((run) => run.status === 'completed')!;
		expect(completedRun).toBeDefined();
		const continuation = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.accountId, accountIdFor(api, LEARNER_TELEGRAM_ID)))
			.all()
			.find((run) => run.status === 'incomplete')!;
		expect(continuation).toBeDefined();
		expect(
			api.db
				.select()
				.from(blindReplyChoices)
				.where(eq(blindReplyChoices.runId, continuation.id))
				.all().length
		).toBe(3);
		api.close();
	});

	it('resets a Slot-less Question whole-answer Options with fresh ids and counts its replies', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'A' });
		const q4Before = storedQuestion(api, 4);
		const q4OptionIdsBefore = q4Before.wholeOptions.map((option) => option.id);
		const q1IdsBefore = questionOptionIds(api, 1);
		const completedId = seedCompletedBlindRun(api, LEARNER_TELEGRAM_ID, {
			1: 'right',
			2: 'right',
			3: 'right',
			4: 'right'
		});
		const survivingBefore = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, completedId))
			.all()
			.filter((reply) => reply.questionId !== q4Before.id);
		const oldDistractors = q4Before.wholeOptions
			.filter((option) => !option.isCorrect)
			.map((option) => option.text)
			.sort();

		const editor = await questionEditor(api, cookie, 4);
		const answers = structuredClone(editor.answers);
		answers[0]!.answer = '25';
		const response = await saveQuestion(api, cookie, 4, { answers });

		expect(response.status).toBe(200);
		const saved = (await response.json()) as AdminQuizQuestionSaveResponse;
		expect(saved.repliesReset).toBe(1);
		expect(saved.question.answers[0]?.answer).toBe('25');
		expect(saved.question.shape).toBe('slot-less');

		const q4After = storedQuestion(api, 4);
		expect(q4After.slots).toEqual([]);
		expect(q4After.wholeOptions).toHaveLength(4);
		expect(q4After.wholeOptions.map((option) => option.id)).not.toEqual(q4OptionIdsBefore);
		expect(chooseOption(q4After.wholeOptions, true).text).toBe('25');
		expect(
			q4After.wholeOptions
				.filter((option) => !option.isCorrect)
				.map((option) => option.text)
				.sort()
		).toEqual(oldDistractors);
		expect(questionOptionIds(api, 1)).toEqual(q1IdsBefore);
		expect(
			api.db
				.select()
				.from(blindReplyChoices)
				.where(eq(blindReplyChoices.questionId, q4Before.id))
				.all()
		).toEqual([]);

		const continuation = api.db
			.select()
			.from(blindRuns)
			.where(eq(blindRuns.accountId, accountIdFor(api, LEARNER_TELEGRAM_ID)))
			.all()
			.find((run) => run.status === 'incomplete')!;
		expect(continuation).toBeDefined();
		const seeded = api.db
			.select()
			.from(blindReplyChoices)
			.where(eq(blindReplyChoices.runId, continuation.id))
			.all();
		expect(replyChoiceKeys(seeded)).toEqual(replyChoiceKeys(survivingBefore));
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
			{
				method: 'GET',
				path: `/api/admin/quizzes/${QUIZ_CODE}/questions/1`
			},
			{ method: 'PUT', path: `/api/admin/quizzes/${QUIZ_CODE}`, body: { name: 'Hijacked' } },
			{
				method: 'PUT',
				path: `/api/admin/quizzes/${QUIZ_CODE}/questions/1`,
				body: { answers: [] }
			}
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
