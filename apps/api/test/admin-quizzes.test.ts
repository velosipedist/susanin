import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
	AdminQuizDetail,
	AdminQuizListResponse,
	AdminQuizNameSaveResponse,
	QuizBlindRunView,
	QuizFeedbackRunView
} from '@susanin/shared';
import {
	blindDontKnows,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions
} from '../src/db/schema';
import { parseQuiz } from '../src/quiz/format';
import { persistQuiz } from '../src/quiz/persist';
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

describe('admin Quiz routes require an admin', () => {
	it('returns 401 without a session and 403 for a non-admin', async () => {
		const api = createAdminApi();
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID, 'A');
		const routes = [
			{ method: 'GET', path: '/api/admin/quizzes' },
			{ method: 'GET', path: `/api/admin/quizzes/${QUIZ_CODE}` },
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
