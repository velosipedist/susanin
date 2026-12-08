import type {
	GroupRunKind,
	HomeResponse,
	QuizListResponse,
	Run,
	SectionListResponse,
	SectionRun,
	Verdicts
} from '@susanin/shared';
import { telegramWebApp } from './telegram';

export type SessionStatus = 'onboarding-required' | 'group-required' | 'signed-out' | 'unavailable';

export type HomeResult =
	| { status: 'ready'; home: HomeResponse }
	| { status: SessionStatus };

export type SectionListResult =
	| { status: 'ready'; list: SectionListResponse }
	| { status: SessionStatus };

export type QuizListResult =
	| { status: 'ready'; list: QuizListResponse }
	| { status: SessionStatus };

/**
 * Exchanges the Mini App's Telegram initData for the signed session cookie.
 * Outside Telegram there is no identity to exchange, so the app stays signed
 * out and points back to the bot.
 */
async function openSession(): Promise<SessionStatus | 'ok'> {
	const initData = telegramWebApp()?.initData ?? '';
	if (!initData) return 'signed-out';

	const auth = await post('/api/auth/telegram', { initData });
	return auth.ok ? 'ok' : authFailure(auth);
}

/** Authenticates the Mini App, then reads the account's home. */
export async function loadLearnerHome(): Promise<HomeResult> {
	const session = await openSession();
	if (session !== 'ok') return { status: session };

	return loadHomeForSession();
}

/** Reads the home again over the existing session cookie, without re-authenticating. */
export async function loadHomeForSession(): Promise<HomeResult> {
	const response = await request('/api/home');

	if (!response.ok) {
		return {
			status: response.status === 403 ? await authFailure(response) : 'unavailable'
		};
	}

	return { status: 'ready', home: (await response.json()) as HomeResponse };
}

/** Reads every filled section, marking the account's group in scope. */
export async function loadSectionList(): Promise<SectionListResult> {
	const session = await openSession();
	if (session !== 'ok') return { status: session };

	const response = await request('/api/sections');

	if (!response.ok) {
		return {
			status: response.status === 403 ? await authFailure(response) : 'unavailable'
		};
	}

	return { status: 'ready', list: (await response.json()) as SectionListResponse };
}

/** Reads every installed Quiz with this learner's Blind and Feedback summaries. */
export async function loadQuizList(): Promise<QuizListResult> {
	const session = await openSession();
	if (session !== 'ok') return { status: session };

	const response = await request('/api/quizzes');

	if (!response.ok) {
		return {
			status: response.status === 403 ? await authFailure(response) : 'unavailable'
		};
	}

	return { status: 'ready', list: (await response.json()) as QuizListResponse };
}

type LoadedRun<T> =
	| { status: 'ready'; run: T }
	| { status: 'empty' | 'signed-out' | 'unavailable' };

export type SectionRunResult = LoadedRun<SectionRun>;

/** Loads one section's cards in route order; topics without gradeable fields are absent. */
export async function loadSectionRun(sectionNumber: number): Promise<SectionRunResult> {
	return loadRun<SectionRun>(`/api/sections/${sectionNumber}/cards`);
}

export type GroupRunResult = LoadedRun<Run>;

/** Loads Learn new (every group section) or Repeat gaps (sections with gaps). */
export async function loadGroupRun(kind: GroupRunKind): Promise<GroupRunResult> {
	return loadRun<Run>(`/api/runs/${kind}`);
}

/** Reads a run response, distinguishing an empty run from a failed load. */
async function loadRun<T extends { cards: unknown[] }>(path: string): Promise<LoadedRun<T>> {
	const response = await request(path);

	if (!response.ok) {
		return { status: response.status === 401 ? 'signed-out' : 'unavailable' };
	}

	const run = (await response.json()) as T;
	return run.cards.length === 0 ? { status: 'empty' } : { status: 'ready', run };
}

export type SaveProgressResult = 'ok' | 'rejected' | 'unavailable';

/** Writes a whole card's verdicts; the API refuses anything partial. */
export async function saveTopicProgress(
	topicId: number,
	verdicts: Verdicts
): Promise<SaveProgressResult> {
	const response = await request(`/api/topics/${topicId}/progress`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ verdicts })
	});

	if (response.ok) return 'ok';
	return response.status === 400 ? 'rejected' : 'unavailable';
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
	try {
		return await fetch(path, { credentials: 'same-origin', ...init });
	} catch {
		return new Response(null, { status: 503 });
	}
}

async function post(path: string, body: unknown): Promise<Response> {
	return request(path, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

async function authFailure(
	response: Response
): Promise<'onboarding-required' | 'group-required' | 'signed-out'> {
	const body = (await response.json().catch(() => null)) as { error?: string } | null;

	if (body?.error === 'onboarding-required') return 'onboarding-required';
	if (body?.error === 'group-required') return 'group-required';
	return 'signed-out';
}
