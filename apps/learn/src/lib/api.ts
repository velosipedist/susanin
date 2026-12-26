import type {
	HomeResponse,
	QuizBlindRunView,
	QuizFeedbackRunView,
	QuizListResponse,
	QuizReplyBody,
	QuizReplyChoice,
	QuizResultCounts,
	QuizRunView,
	Run,
	SectionListResponse,
	SectionRun,
	TourListResponse,
	TourRunKind,
	Verdicts
} from '@susanin/shared';
import { telegramWebApp } from './telegram';

export type SessionStatus = 'onboarding-required' | 'signed-out' | 'unavailable';

export type TourListResult =
	| { status: 'ready'; list: TourListResponse }
	| { status: SessionStatus };

export type TourHomeResult =
	| { status: 'ready'; home: HomeResponse }
	| { status: SessionStatus | 'not-found' };

export type SectionListResult =
	| { status: 'ready'; list: SectionListResponse }
	| { status: SessionStatus | 'not-found' };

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

type SessionResult = { status: 'response'; response: Response } | { status: SessionStatus };

/**
 * Sends a learner request over the existing session cookie, opening a session
 * from initData only when the server answers 401. Telegram's initData expires
 * five minutes after the Mini App opens, so exchanging it before every request
 * would report a signed-out state mid-run even while the cookie is still valid.
 */
async function requestWithSession(
	path: string,
	init: RequestInit = {}
): Promise<SessionResult> {
	const response = await request(path, init);
	if (response.status !== 401) return { status: 'response', response };

	const session = await openSession();
	if (session !== 'ok') return { status: session };

	return { status: 'response', response: await request(path, init) };
}

/** Authenticates the Mini App when needed, then reads one Tour's study home. */
export async function loadTourHome(alias: string): Promise<TourHomeResult> {
	const result = await requestWithSession(tourPath(alias));
	if (result.status !== 'response') return { status: result.status };

	return tourHomeResult(result.response);
}

/** Reads the Tour home again over the existing session cookie, without re-authenticating. */
export async function loadTourHomeForSession(alias: string): Promise<TourHomeResult> {
	return tourHomeResult(await request(tourPath(alias)));
}

function tourPath(alias: string): string {
	return `/api/tours/${encodeURIComponent(alias)}`;
}

async function tourHomeResult(response: Response): Promise<TourHomeResult> {
	if (response.status === 404) return { status: 'not-found' };
	if (!response.ok) return { status: await sessionFailure(response) };

	return { status: 'ready', home: (await response.json()) as HomeResponse };
}

/** Reads every Showable Tour in directory order. */
export async function loadTourList(): Promise<TourListResult> {
	return loadLearnerList<TourListResponse>('/api/tours');
}

/** Reads every filled section of one Tour in route order. */
export async function loadSectionList(alias: string): Promise<SectionListResult> {
	const result = await requestWithSession(`${tourPath(alias)}/sections`);
	if (result.status !== 'response') return { status: result.status };

	const response = result.response;
	if (response.status === 404) return { status: 'not-found' };
	if (!response.ok) return { status: await sessionFailure(response) };

	return { status: 'ready', list: (await response.json()) as SectionListResponse };
}

/** Reads every installed Quiz with this learner's Blind and Feedback summaries. */
export async function loadQuizList(): Promise<QuizListResult> {
	return loadLearnerList<QuizListResponse>('/api/quizzes');
}

type RunLoadResult<T extends QuizRunView> =
	| { status: 'ready'; run: T }
	| { status: SessionStatus | 'not-found' };

export type QuizRunLoadResult = RunLoadResult<QuizBlindRunView>;

type RunReplyResult<T extends QuizRunView> =
	| { status: 'ready'; run: T }
	| { status: SessionStatus | 'rejected' | 'locked' };

export type QuizReplyResult = RunReplyResult<QuizBlindRunView>;

export type QuizFinishResult =
	| { status: 'ready'; counts: QuizResultCounts }
	| { status: SessionStatus | 'incomplete' | 'locked' };

/** Opens a session when needed, then starts or resumes a Blind Run for one Quiz. */
export async function startBlindRun(code: string): Promise<QuizRunLoadResult> {
	return sessionRun<QuizBlindRunView>(`/api/quizzes/${encodeURIComponent(code)}/blind-run`, {
		method: 'POST'
	});
}

/** Opens a session when needed, then discards the unfinished Blind Run's replies. */
export async function restartBlindRun(code: string): Promise<QuizRunLoadResult> {
	return sessionRun<QuizBlindRunView>(
		`/api/quizzes/${encodeURIComponent(code)}/blind-run/restart`,
		{ method: 'POST' }
	);
}

/** Writes one complete Question reply; Blind replies stay editable until finish. */
export async function saveBlindReply(
	code: string,
	questionNumber: number,
	choices: QuizReplyChoice[]
): Promise<QuizReplyResult> {
	return putRunReply<QuizBlindRunView>(
		blindQuestionPath(code, questionNumber),
		{ choices } satisfies QuizReplyBody
	);
}

/** Resolves one Blind Run Question as Don't know without choosing an Option. */
export async function saveBlindDontKnow(
	code: string,
	questionNumber: number
): Promise<QuizReplyResult> {
	return putRunReply<QuizBlindRunView>(blindQuestionPath(code, questionNumber), {
		dontKnow: true
	});
}

function blindQuestionPath(code: string, questionNumber: number): string {
	return `/api/quizzes/${encodeURIComponent(code)}/blind-run/questions/${questionNumber}`;
}

/** Finishes a fully answered Blind Run and returns its counts only. */
export async function finishBlindRun(code: string): Promise<QuizFinishResult> {
	return finishRun(`/api/quizzes/${encodeURIComponent(code)}/blind-run/finish`);
}

export type FeedbackRunLoadResult =
	| RunLoadResult<QuizFeedbackRunView>
	| { status: 'not-available' };

export type FeedbackReplyResult = RunReplyResult<QuizFeedbackRunView>;

/** Opens a session when needed, then starts or resumes a Feedback Run for one Quiz. */
export async function startFeedbackRun(code: string): Promise<FeedbackRunLoadResult> {
	const result = await requestWithSession(
		`/api/quizzes/${encodeURIComponent(code)}/feedback-run`,
		{ method: 'POST' }
	);
	if (result.status !== 'response') return { status: result.status };

	const response = result.response;
	if (response.ok) {
		return { status: 'ready', run: (await response.json()) as QuizFeedbackRunView };
	}
	if (response.status === 404) return { status: 'not-found' };
	if (response.status === 409) return { status: 'not-available' };

	return { status: await sessionFailure(response) };
}

/** Writes one Feedback Question reply; the server locks it once submitted. */
export async function saveFeedbackReply(
	code: string,
	questionNumber: number,
	choices: QuizReplyChoice[]
): Promise<FeedbackReplyResult> {
	return putRunReply<QuizFeedbackRunView>(
		`/api/quizzes/${encodeURIComponent(code)}/feedback-run/questions/${questionNumber}`,
		{ choices } satisfies QuizReplyBody
	);
}

/** Finishes a fully answered Feedback pass and returns that pass's counts only. */
export async function finishFeedbackRun(code: string): Promise<QuizFinishResult> {
	return finishRun(`/api/quizzes/${encodeURIComponent(code)}/feedback-run/finish`);
}

/** Writes one run Question reply, including a Don't know marker, and maps its refusals. */
async function putRunReply<T extends QuizRunView>(
	path: string,
	body: QuizReplyBody | { dontKnow: true }
): Promise<RunReplyResult<T>> {
	const result = await requestWithSession(path, {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	if (result.status !== 'response') return { status: result.status };

	const response = result.response;
	if (response.ok) return { status: 'ready', run: (await response.json()) as T };

	switch (response.status) {
		case 400:
			return { status: 'rejected' };
		case 409:
			return { status: 'locked' };
		default:
			return { status: await sessionFailure(response) };
	}
}

/** Finishes a fully answered run and maps its refusals. */
async function finishRun(path: string): Promise<QuizFinishResult> {
	const result = await requestWithSession(path, { method: 'POST' });
	if (result.status !== 'response') return { status: result.status };

	const response = result.response;
	if (response.ok) {
		return { status: 'ready', counts: (await response.json()) as QuizResultCounts };
	}

	switch (response.status) {
		case 409: {
			const body = (await response.json().catch(() => null)) as { error?: string } | null;
			return { status: body?.error === 'run-completed' ? 'locked' : 'incomplete' };
		}
		default:
			return { status: await sessionFailure(response) };
	}
}

/** Opens a session when needed, then reads one run response with mapped failures. */
async function sessionRun<T extends QuizRunView>(
	path: string,
	init: RequestInit
): Promise<RunLoadResult<T>> {
	const result = await requestWithSession(path, init);
	if (result.status !== 'response') return { status: result.status };

	const response = result.response;
	if (response.ok) return { status: 'ready', run: (await response.json()) as T };
	if (response.status === 404) return { status: 'not-found' };

	return { status: await sessionFailure(response) };
}

/** Opens a session when needed, then reads one learner list, mapping auth failures. */
async function loadLearnerList<T>(
	path: string
): Promise<{ status: 'ready'; list: T } | { status: SessionStatus }> {
	const result = await requestWithSession(path);
	if (result.status !== 'response') return { status: result.status };

	const response = result.response;
	if (!response.ok) return { status: await sessionFailure(response) };

	return { status: 'ready', list: (await response.json()) as T };
}

type LoadedRun<T> =
	| { status: 'ready'; run: T }
	| { status: 'empty' | 'signed-out' | 'unavailable' };

export type SectionRunResult = LoadedRun<SectionRun>;

/** Loads one section's cards in route order; topics without gradeable fields are absent. */
export async function loadSectionRun(
	alias: string,
	sectionNumber: number
): Promise<SectionRunResult> {
	return loadRun<SectionRun>(`${tourPath(alias)}/sections/${sectionNumber}/cards`);
}

export type TourRunResult = LoadedRun<Run>;

/** Loads Learn new (every filled section) or Repeat gaps (sections with gaps) for one Tour. */
export async function loadTourRun(alias: string, kind: TourRunKind): Promise<TourRunResult> {
	return loadRun<Run>(`${tourPath(alias)}/runs/${kind}`);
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

/** Writes a whole Milestone's verdicts for one Tour; the API refuses anything partial. */
export async function saveMilestoneProgress(
	alias: string,
	milestoneId: number,
	verdicts: Verdicts
): Promise<SaveProgressResult> {
	const response = await request(`${tourPath(alias)}/milestones/${milestoneId}/progress`, {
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
): Promise<'onboarding-required' | 'signed-out'> {
	const body = (await response.json().catch(() => null)) as { error?: string } | null;

	if (body?.error === 'onboarding-required') return 'onboarding-required';
	return 'signed-out';
}

/** Maps a request refused for session reasons; anything else is unavailable. */
async function sessionFailure(response: Response): Promise<SessionStatus> {
	switch (response.status) {
		case 401:
			return 'signed-out';
		case 403:
			return authFailure(response);
		default:
			return 'unavailable';
	}
}
