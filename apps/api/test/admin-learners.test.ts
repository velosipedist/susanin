import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type {
	AdminLearnerListResponse,
	AdminLearnerSummary
} from '@susanin/shared';
import {
	accounts,
	blindReplyChoices,
	blindRuns,
	feedbackRuns,
	quizzes
} from '../src/db/schema';
import { parseQuiz } from '../src/quiz/format';
import { persistQuiz } from '../src/quiz/persist';
import { loadStoredQuestions } from '../src/quiz-runs';
import { cookieForLearner, createTestApi, onboardLearner, signIn, type TestApi } from './helpers';

const ADMIN_TELEGRAM_ID = 8701;
const LEARNER_TELEGRAM_ID = 8702;
const FIXTURE = fileURLToPath(new URL('./fixtures/quiz.yaml', import.meta.url));
const QUIZ_CODE = 'sample-general-history';
const SECOND_QUIZ_CODE = 'another-quiz';

function seedSecondQuiz(api: TestApi): void {
	persistQuiz({
		db: api.db,
		quiz: {
			code: SECOND_QUIZ_CODE,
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
	persistQuiz({ db: api.db, quiz: parseQuiz(readFileSync(FIXTURE, 'utf8')) });
	seedSecondQuiz(api);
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

function seedBlindRun(
	api: TestApi,
	input: {
		code: string;
		telegramId: number;
		status: 'incomplete' | 'completed';
		answers?: Record<number, boolean>;
		startedAt?: number;
	}
): number {
	const startedAt = input.startedAt ?? 10;
	const run = api.db
		.insert(blindRuns)
		.values({
			quizId: quizId(api, input.code),
			accountId: accountIdFor(api, input.telegramId),
			status: input.status,
			startedAt,
			completedAt: input.status === 'completed' ? startedAt + 10 : null
		})
		.returning({ id: blindRuns.id })
		.get();
	if (!run) throw new Error('Could not insert Blind Run');

	const questions = loadStoredQuestions(api.db, quizId(api, input.code));
	for (const [number, correct] of Object.entries(input.answers ?? {})) {
		const question = questions.find((candidate) => candidate.number === Number(number));
		if (!question) throw new Error(`Missing Question ${number}`);

		if (question.slots.length === 0) {
			const option = question.wholeOptions.find((candidate) => candidate.isCorrect === correct);
			if (!option) throw new Error('Missing Option');
			api.db
				.insert(blindReplyChoices)
				.values({
					runId: run.id,
					questionId: question.id,
					slotId: null,
					optionId: option.id
				})
				.run();
			continue;
		}

		for (const slot of question.slots) {
			const option = slot.options.find((candidate) => candidate.isCorrect === correct);
			if (!option) throw new Error('Missing Option');
			api.db
				.insert(blindReplyChoices)
				.values({
					runId: run.id,
					questionId: question.id,
					slotId: slot.id,
					optionId: option.id
				})
				.run();
		}
	}

	return run.id;
}

function seedFeedbackRun(
	api: TestApi,
	input: {
		code: string;
		telegramId: number;
		status: 'incomplete' | 'completed';
	}
): void {
	const startedAt = 30;
	api.db
		.insert(feedbackRuns)
		.values({
			quizId: quizId(api, input.code),
			accountId: accountIdFor(api, input.telegramId),
			blindRunId: null,
			status: input.status,
			startedAt,
			completedAt: input.status === 'completed' ? startedAt + 10 : null
		})
		.run();
}

async function readLearnerList(api: TestApi, cookie: string): Promise<AdminLearnerListResponse> {
	const response = await api.app.request('/api/admin/learners', { headers: { cookie } });
	expect(response.status).toBe(200);
	return (await response.json()) as AdminLearnerListResponse;
}

async function readSummaryResponse(
	api: TestApi,
	cookie: string,
	telegramId: number | string
): Promise<Response> {
	return api.app.request(`/api/admin/learners/${telegramId}`, {
		headers: { cookie }
	});
}

async function readSummary(
	api: TestApi,
	cookie: string,
	telegramId: number
): Promise<AdminLearnerSummary> {
	const response = await readSummaryResponse(api, cookie, telegramId);
	expect(response.status).toBe(200);
	return (await response.json()) as AdminLearnerSummary;
}

describe('admin Learners home list over HTTP', () => {
	it('lists every account with Telegram id and display name only, including ungrouped accounts', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: LEARNER_TELEGRAM_ID, firstName: 'Mei', group: 'B' });
		await onboardLearner(api, { telegramId: 8703, firstName: 'Arjun', group: 'C' });
		await onboardLearner(api, { telegramId: 8704, firstName: 'Una', group: 'A' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8704))
			.run();

		const list = await readLearnerList(api, cookie);

		expect(list).toEqual({
			learners: [
				{ telegramId: 8703, displayName: 'Arjun' },
				{ telegramId: LEARNER_TELEGRAM_ID, displayName: 'Mei' },
				{ telegramId: ADMIN_TELEGRAM_ID, displayName: 'Niko' },
				{ telegramId: 8704, displayName: 'Una' }
			]
		});
		for (const row of list.learners) {
			expect(Object.keys(row).sort()).toEqual(['displayName', 'telegramId']);
		}
		api.close();
	});
});

describe('admin learner summary over HTTP', () => {
	it('lists every installed Quiz including not-started, with status, Rating and no per-Question breakdown', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			firstName: 'Mei',
			group: 'A'
		});

		const initial = await readSummary(api, cookie, LEARNER_TELEGRAM_ID);
		expect(initial).toEqual({
			learner: { telegramId: LEARNER_TELEGRAM_ID, displayName: 'Mei' },
			quizzes: [
				{
					code: SECOND_QUIZ_CODE,
					name: 'Another Invented Quiz',
					status: 'not-started',
					rating: null,
					feedbackStatus: 'none'
				},
				{
					code: QUIZ_CODE,
					name: 'Sample General History',
					status: 'not-started',
					rating: null,
					feedbackStatus: 'none'
				}
			]
		});

		seedBlindRun(api, {
			code: QUIZ_CODE,
			telegramId: LEARNER_TELEGRAM_ID,
			status: 'completed',
			answers: { 1: true, 2: true, 3: false, 4: false }
		});
		seedBlindRun(api, {
			code: SECOND_QUIZ_CODE,
			telegramId: LEARNER_TELEGRAM_ID,
			status: 'incomplete',
			answers: { 1: true }
		});

		const summary = await readSummary(api, cookie, LEARNER_TELEGRAM_ID);
		expect(Object.keys(summary).sort()).toEqual(['learner', 'quizzes']);
		expect(Object.keys(summary.learner).sort()).toEqual(['displayName', 'telegramId']);
		expect(summary).toEqual({
			learner: { telegramId: LEARNER_TELEGRAM_ID, displayName: 'Mei' },
			quizzes: [
				{
					code: SECOND_QUIZ_CODE,
					name: 'Another Invented Quiz',
					status: 'open',
					rating: null,
					feedbackStatus: 'none'
				},
				{
					code: QUIZ_CODE,
					name: 'Sample General History',
					status: 'completed',
					rating: 50,
					feedbackStatus: 'none'
				}
			]
		});
		for (const row of summary.quizzes) {
			expect(Object.keys(row).sort()).toEqual([
				'code',
				'feedbackStatus',
				'name',
				'rating',
				'status'
			]);
		}
		expect(JSON.stringify(summary)).not.toContain('questions');
		api.close();
	});

	it('reports open and completed Feedback Run status without changing Rating', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, {
			telegramId: LEARNER_TELEGRAM_ID,
			firstName: 'Mei',
			group: 'A'
		});
		seedBlindRun(api, {
			code: QUIZ_CODE,
			telegramId: LEARNER_TELEGRAM_ID,
			status: 'completed',
			answers: { 1: true, 2: true, 3: true, 4: false }
		});
		seedBlindRun(api, {
			code: SECOND_QUIZ_CODE,
			telegramId: LEARNER_TELEGRAM_ID,
			status: 'completed',
			answers: { 1: true }
		});
		seedFeedbackRun(api, {
			code: QUIZ_CODE,
			telegramId: LEARNER_TELEGRAM_ID,
			status: 'incomplete'
		});
		seedFeedbackRun(api, {
			code: SECOND_QUIZ_CODE,
			telegramId: LEARNER_TELEGRAM_ID,
			status: 'completed'
		});

		const summary = await readSummary(api, cookie, LEARNER_TELEGRAM_ID);

		expect(summary.quizzes).toEqual([
			{
				code: SECOND_QUIZ_CODE,
				name: 'Another Invented Quiz',
				status: 'completed',
				rating: 100,
				feedbackStatus: 'completed'
			},
			{
				code: QUIZ_CODE,
				name: 'Sample General History',
				status: 'completed',
				rating: 75,
				feedbackStatus: 'open'
			}
		]);
		api.close();
	});

	it('returns 404 for a missing learner or invalid Telegram id, and summaries an ungrouped account', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		await onboardLearner(api, { telegramId: 8704, firstName: 'Una', group: 'A' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 8704))
			.run();

		const ungrouped = await readSummary(api, cookie, 8704);
		expect(ungrouped.learner).toEqual({ telegramId: 8704, displayName: 'Una' });
		expect(ungrouped.quizzes).toHaveLength(2);
		expect((await readSummaryResponse(api, cookie, 999999)).status).toBe(404);
		expect((await readSummaryResponse(api, cookie, 'not-a-number')).status).toBe(404);
		api.close();
	});
});

describe('admin learner routes require an admin', () => {
	it('returns 401 without a session and 403 for a non-admin', async () => {
		const api = createAdminApi();
		const learner = await cookieForLearner(
			api,
			LEARNER_TELEGRAM_ID,
			'A',
			'Mei'
		);
		const routes = ['/api/admin/learners', `/api/admin/learners/${LEARNER_TELEGRAM_ID}`];

		for (const path of routes) {
			const asLearner = await api.app.request(path, { headers: { cookie: learner } });
			expect(asLearner.status, `${path} as learner`).toBe(403);

			const anonymous = await api.app.request(path);
			expect(anonymous.status, `${path} unauthenticated`).toBe(401);
		}
		api.close();
	});
});
