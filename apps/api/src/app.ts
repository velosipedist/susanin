import { eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { FIELD_STATE_VALUES, GROUPS, isGroup, isGroupRunKind, type Group } from '@susanin/shared';
import {
	assignSectionGroup,
	isAdminAccount,
	loadCohort,
	loadDashboard,
	loadPeople,
	moveAccountGroup,
	setAccountAdmin
} from './admin';
import {
	appendTopic,
	deleteTopic,
	draftMatchesStoredTopics,
	loadSectionDraft,
	reorderSectionTopics,
	reviewSectionDraft,
	saveSectionDraft,
	sectionDraftBodySchema
} from './admin-content';
import { InitDataError, validateInitData, type TelegramInitUser } from './auth/init-data';
import {
	createOidcState,
	createPendingOidcLogin,
	createPkcePair,
	createTelegramOidcClient,
	readPendingOidcLogin,
	type OidcClient,
	type OidcIdentity
} from './auth/oidc';
import { SESSION_COOKIE, createSessionToken, readSessionToken } from './auth/session';
import type { ApiConfig } from './config';
import { constantTimeEqual } from './constant-time';
import type { SusaninDatabase } from './db';
import { accounts } from './db/schema';
import { loadHome, loadSectionList } from './home';
import {
	finishFeedbackRun,
	loadFeedbackRun,
	startFeedbackRun,
	writeFeedbackReply,
	type FeedbackRunFailure,
	type FeedbackRunOutcome
} from './feedback-runs';
import {
	finishBlindRun,
	loadBlindRun,
	restartBlindRun,
	startBlindRun,
	writeBlindReply,
	type BlindRunFailure,
	type BlindRunOutcome
} from './quiz-runs';
import { loadQuizList } from './quizzes';
import { gradeTopic, loadGroupRun, loadSectionRun } from './runs';
import {
	chooseGroup,
	findAccountById,
	findAccountByTelegramId,
	startOnboarding,
	submitInvite
} from './onboarding';

export type ApiContext = {
	db: SusaninDatabase;
	config: ApiConfig;
	/** Tests inject a fake; the app builds the Telegram client when omitted. */
	oidc?: OidcClient | null;
};

type Account = NonNullable<ReturnType<typeof findAccountById>>;

type GroupedLearner = { account: Account; group: Group };

const OIDC_COOKIE = 'susanin_oidc';
const OIDC_COOKIE_PATH = '/api/admin/auth';
const OIDC_COOKIE_TTL_SECONDS = 10 * 60;

const botUserSchema = z.object({
	telegramId: z.number().int().positive(),
	firstName: z.string().trim().min(1).max(100)
});

const inviteSchema = botUserSchema.extend({ code: z.string().min(1) });

const groupSchema = z.object({ telegramId: z.number().int().positive(), group: z.enum(GROUPS) });

const authSchema = z.object({ initData: z.string() });

const verdictsSchema = z.object({
	verdicts: z.record(z.string(), z.enum(FIELD_STATE_VALUES))
});

const quizReplySchema = z.object({
	choices: z.array(
		z.object({
			slot: z.number().int().positive().nullable(),
			optionId: z.number().int().positive()
		})
	)
});

const sectionOrderSchema = z.object({
	topicIds: z.array(z.number().int().positive())
});
const topicDeleteSchema = z.object({ resetProgress: z.boolean().optional() });

const sectionGroupSchema = z.object({ group: z.enum(GROUPS).nullable() });
const accountGroupSchema = z.object({ group: z.enum(GROUPS) });
const adminFlagSchema = z.object({ isAdmin: z.boolean() });

/** Maps a Blind Run failure to the learner API's `{ error }` convention. */
function blindFailureResponse(c: Context, result: BlindRunFailure): Response {
	return c.json({ error: result.error }, result.code);
}

/** Maps a Blind Run outcome to a run payload or the learner API's error convention. */
function blindRunResponse(c: Context, result: BlindRunOutcome): Response {
	if (result.status === 'error') return blindFailureResponse(c, result);
	return c.json(result.run);
}

/** Maps a Feedback Run failure to the learner API's `{ error }` convention. */
function feedbackFailureResponse(c: Context, result: FeedbackRunFailure): Response {
	return c.json({ error: result.error }, result.code);
}

/** Maps a Feedback Run outcome to a run payload or the learner API's error convention. */
function feedbackRunResponse(c: Context, result: FeedbackRunOutcome): Response {
	if (result.status === 'error') return feedbackFailureResponse(c, result);
	return c.json(result.run);
}

export function createApp({ db, config, oidc: providedOidc }: ApiContext): Hono {
	const app = new Hono();
	const oidc = providedOidc === undefined ? defaultOidcClient(config) : providedOidc;

	app.get('/api/health', (c) => c.json({ ok: true }));

	app.post('/api/auth/telegram', async (c) => {
		const parsed = authSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-request' }, 400);
		}

		let user: TelegramInitUser;
		try {
			user = validateInitData(parsed.data.initData, {
				botToken: config.botToken,
				now: config.now(),
				maxAgeSeconds: config.initDataMaxAgeSeconds
			});
		} catch (error) {
			if (error instanceof InitDataError) {
				return c.json({ error: 'invalid-init-data', reason: error.reason }, 401);
			}
			throw error;
		}

		const account = findAccountByTelegramId(db, user.id);
		if (!account) {
			return c.json({ error: 'onboarding-required' }, 403);
		}

		if (!account.groupName) {
			return c.json({ error: 'group-required' }, 403);
		}

		const displayName = user.firstName.trim() || account.displayName;
		if (displayName !== account.displayName) {
			db.update(accounts)
				.set({ displayName })
				.where(eq(accounts.id, account.id))
				.run();
		}

		setSessionCookie(c, config, account.id);
		return c.json({ ok: true });
	});

	app.get('/api/home', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		return c.json(loadHome(db, learner.account, learner.group));
	});

	app.get('/api/sections', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		return c.json(loadSectionList(db, learner.account, learner.group));
	});

	app.get('/api/quizzes', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		return c.json(loadQuizList(db, learner.account.id));
	});

	app.get('/api/quizzes/:code/blind-run', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const result = loadBlindRun(db, {
			accountId: learner.account.id,
			code: c.req.param('code')
		});
		return blindRunResponse(c, result);
	});

	app.post('/api/quizzes/:code/blind-run', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const result = startBlindRun(db, {
			accountId: learner.account.id,
			code: c.req.param('code'),
			startedAt: config.now()
		});
		return blindRunResponse(c, result);
	});

	app.post('/api/quizzes/:code/blind-run/restart', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const result = restartBlindRun(db, {
			accountId: learner.account.id,
			code: c.req.param('code'),
			startedAt: config.now()
		});
		return blindRunResponse(c, result);
	});

	app.put('/api/quizzes/:code/blind-run/questions/:number', async (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const questionNumber = routeId(c.req.param('number'));
		if (questionNumber === undefined) {
			return c.json({ error: 'question-not-found' }, 404);
		}

		const parsed = quizReplySchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-reply' }, 400);
		}

		const result = writeBlindReply(db, {
			accountId: learner.account.id,
			code: c.req.param('code'),
			questionNumber,
			choices: parsed.data.choices
		});
		return blindRunResponse(c, result);
	});

	app.post('/api/quizzes/:code/blind-run/finish', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const result = finishBlindRun(db, {
			accountId: learner.account.id,
			code: c.req.param('code'),
			completedAt: config.now()
		});

		if (result.status === 'error') {
			return blindFailureResponse(c, result);
		}
		return c.json(result.counts);
	});

	app.get('/api/quizzes/:code/feedback-run', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const result = loadFeedbackRun(db, {
			accountId: learner.account.id,
			code: c.req.param('code')
		});
		return feedbackRunResponse(c, result);
	});

	app.post('/api/quizzes/:code/feedback-run', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const result = startFeedbackRun(db, {
			accountId: learner.account.id,
			code: c.req.param('code'),
			startedAt: config.now()
		});
		return feedbackRunResponse(c, result);
	});

	app.put('/api/quizzes/:code/feedback-run/questions/:number', async (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const questionNumber = routeId(c.req.param('number'));
		if (questionNumber === undefined) {
			return c.json({ error: 'question-not-found' }, 404);
		}

		const parsed = quizReplySchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-reply' }, 400);
		}

		const result = writeFeedbackReply(db, {
			accountId: learner.account.id,
			code: c.req.param('code'),
			questionNumber,
			choices: parsed.data.choices
		});
		return feedbackRunResponse(c, result);
	});

	app.post('/api/quizzes/:code/feedback-run/finish', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const result = finishFeedbackRun(db, {
			accountId: learner.account.id,
			code: c.req.param('code'),
			completedAt: config.now()
		});

		if (result.status === 'error') {
			return feedbackFailureResponse(c, result);
		}
		return c.json(result.counts);
	});

	app.get('/api/runs/:kind', (c) => {
		const learner = requireGroupedLearner(c, db, config);
		if (learner instanceof Response) return learner;

		const kind = c.req.param('kind');
		if (!isGroupRunKind(kind)) {
			return c.json({ error: 'run-not-found' }, 404);
		}

		return c.json(
			loadGroupRun(db, { accountId: learner.account.id, group: learner.group, kind })
		);
	});

	app.get('/api/sections/:number/cards', (c) => {
		const account = requireAccount(c, db, config);
		if (account instanceof Response) return account;

		const sectionNumber = routeId(c.req.param('number'));
		if (sectionNumber === undefined) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		const run = loadSectionRun(db, sectionNumber);
		if (!run) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		return c.json(run);
	});

	app.post('/api/topics/:topicId/progress', async (c) => {
		const account = requireAccount(c, db, config);
		if (account instanceof Response) return account;

		const topicId = routeId(c.req.param('topicId'));
		if (topicId === undefined) {
			return c.json({ error: 'topic-not-found' }, 404);
		}

		const parsed = verdictsSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-verdicts' }, 400);
		}

		const result = gradeTopic(db, {
			accountId: account.id,
			topicId,
			gradedAt: config.now(),
			verdicts: parsed.data.verdicts
		});

		switch (result.status) {
			case 'ok':
				return c.json({ ok: true });
			case 'not-found':
				return c.json({ error: 'topic-not-found' }, 404);
			case 'no-fields':
				return c.json({ error: 'no-gradeable-fields' }, 400);
			case 'incomplete':
				return c.json({ error: 'incomplete-card' }, 400);
		}
	});

	app.get('/api/admin/auth/methods', (c) => {
		return c.json({ telegram: Boolean(oidc) });
	});

	app.get('/api/admin/auth/login', (c) => {
		if (!oidc) {
			return c.redirect(adminLanding(config, 'login-unavailable'));
		}

		const { verifier, challenge } = createPkcePair();
		const state = createOidcState();

		setCookie(
			c,
			OIDC_COOKIE,
			createPendingOidcLogin(config.sessionSecret, {
				state,
				codeVerifier: verifier,
				expiresAt: config.now() + OIDC_COOKIE_TTL_SECONDS * 1000
			}),
			{
				path: OIDC_COOKIE_PATH,
				httpOnly: true,
				sameSite: 'Lax',
				secure: config.cookieSecure,
				maxAge: OIDC_COOKIE_TTL_SECONDS
			}
		);

		return c.redirect(oidc.authorizationUrl({ state, codeChallenge: challenge }));
	});

	app.get('/api/admin/auth/callback', async (c) => {
		if (!oidc) {
			return c.redirect(adminLanding(config, 'login-unavailable'));
		}

		const pending = readPendingOidcLogin(
			config.sessionSecret,
			getCookie(c, OIDC_COOKIE),
			config.now()
		);
		deleteCookie(c, OIDC_COOKIE, { path: OIDC_COOKIE_PATH });

		const code = c.req.query('code');
		const state = c.req.query('state');

		if (!pending || !code || !state || !constantTimeEqual(pending.state, state)) {
			return c.redirect(adminLanding(config, 'login-failed'));
		}

		let identity: OidcIdentity;
		try {
			identity = await oidc.exchange({ code, codeVerifier: pending.codeVerifier });
		} catch {
			return c.redirect(adminLanding(config, 'login-failed'));
		}

		const account = findAccountByTelegramId(db, identity.telegramId);
		if (!account) {
			return c.redirect(adminLanding(config, 'not-invited'));
		}

		const displayName = identity.firstName.trim() || account.displayName;
		if (displayName !== account.displayName) {
			db.update(accounts)
				.set({ displayName })
				.where(eq(accounts.id, account.id))
				.run();
		}

		setSessionCookie(c, config, account.id);
		return c.redirect(adminLanding(config));
	});

	app.get('/api/admin/session', (c) => {
		const account = sessionAccount(c, db, config);
		if (!account) {
			return c.json({ error: 'unauthorized' }, 401);
		}

		return c.json({
			account: {
				telegramId: account.telegramId,
				displayName: account.displayName,
				group: isGroup(account.groupName) ? account.groupName : null,
				isAdmin: isAdminAccount(account, config)
			}
		});
	});

	app.get('/api/admin/dashboard', (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		return c.json(loadDashboard(db));
	});

	app.get('/api/admin/sections/:number', (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const sectionNumber = routeId(c.req.param('number'));
		if (sectionNumber === undefined) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		const draft = loadSectionDraft(db, sectionNumber);
		if (!draft) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		return c.json(draft);
	});

	app.post('/api/admin/sections/:number/review', async (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const sectionNumber = routeId(c.req.param('number'));
		if (sectionNumber === undefined) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		const parsed = sectionDraftBodySchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-draft' }, 400);
		}

		const stored = loadSectionDraft(db, sectionNumber);
		if (!stored) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		if (!draftMatchesStoredTopics(stored, parsed.data)) {
			return c.json({ error: 'invalid-topics' }, 400);
		}

		return c.json(reviewSectionDraft(db, stored, parsed.data));
	});

	app.put('/api/admin/sections/:number', async (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const sectionNumber = routeId(c.req.param('number'));
		if (sectionNumber === undefined) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		const parsed = sectionDraftBodySchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-draft' }, 400);
		}

		const result = saveSectionDraft(db, sectionNumber, parsed.data);

		switch (result.status) {
			case 'ok':
				return c.json({ ok: true, draft: result.draft });
			case 'not-found':
				return c.json({ error: 'section-not-found' }, 404);
			case 'invalid-topics':
				return c.json({ error: 'invalid-topics' }, 400);
			case 'progress-affected':
				return c.json(
					{
						error: 'progress-affected',
						affectedTopicIds: result.review.affectedTopicIds,
						affectedLearners: result.review.affectedLearners,
						review: result.review
					},
					409
				);
		}
	});

	app.post('/api/admin/sections/:number/topics', (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const sectionNumber = routeId(c.req.param('number'));
		if (sectionNumber === undefined) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		const topic = appendTopic(db, sectionNumber);
		if (!topic) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		return c.json({ ok: true, topic });
	});

	app.put('/api/admin/sections/:number/order', async (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const sectionNumber = routeId(c.req.param('number'));
		if (sectionNumber === undefined) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		const parsed = sectionOrderSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-order' }, 400);
		}

		const result = reorderSectionTopics(db, sectionNumber, parsed.data.topicIds);

		switch (result.status) {
			case 'ok':
				return c.json({ ok: true, draft: result.draft });
			case 'not-found':
				return c.json({ error: 'section-not-found' }, 404);
			case 'invalid-topics':
				return c.json({ error: 'invalid-topics' }, 400);
		}
	});

	app.delete('/api/admin/topics/:topicId', async (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const topicId = routeId(c.req.param('topicId'));
		if (topicId === undefined) {
			return c.json({ error: 'topic-not-found' }, 404);
		}

		const parsed = topicDeleteSchema.safeParse((await readJson(c.req.raw)) ?? {});
		if (!parsed.success) {
			return c.json({ error: 'invalid-request' }, 400);
		}

		const result = deleteTopic(db, topicId, parsed.data.resetProgress);

		switch (result.status) {
			case 'ok':
				return c.json({ ok: true });
			case 'not-found':
				return c.json({ error: 'topic-not-found' }, 404);
			case 'progress-affected':
				return c.json(
					{
						error: 'progress-affected',
						affectedTopicIds: result.affectedTopicIds,
						affectedLearners: result.affectedLearners,
						topicName: result.topicName
					},
					409
				);
		}
	});

	app.get('/api/admin/cohort', (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		return c.json(loadCohort(db));
	});

	app.put('/api/admin/sections/:number/group', async (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const sectionNumber = routeId(c.req.param('number'));
		if (sectionNumber === undefined) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		const parsed = sectionGroupSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-group' }, 400);
		}

		const ok = assignSectionGroup(db, {
			sectionNumber,
			group: parsed.data.group
		});
		if (!ok) {
			return c.json({ error: 'section-not-found' }, 404);
		}

		return c.json(loadCohort(db));
	});

	app.get('/api/admin/people', (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		return c.json(loadPeople(db, config));
	});

	app.put('/api/admin/accounts/:telegramId/group', async (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const telegramId = routeId(c.req.param('telegramId'));
		if (telegramId === undefined) {
			return c.json({ error: 'account-not-found' }, 404);
		}

		const parsed = accountGroupSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-group' }, 400);
		}

		const ok = moveAccountGroup(db, { telegramId, group: parsed.data.group });
		if (!ok) {
			return c.json({ error: 'account-not-found' }, 404);
		}

		return c.json(loadPeople(db, config));
	});

	app.put('/api/admin/accounts/:telegramId/admin', async (c) => {
		const denied = requireAdmin(c, db, config);
		if (denied) return denied;

		const telegramId = routeId(c.req.param('telegramId'));
		if (telegramId === undefined) {
			return c.json({ error: 'account-not-found' }, 404);
		}

		const parsed = adminFlagSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-request' }, 400);
		}

		const ok = setAccountAdmin(db, {
			telegramId,
			isAdmin: parsed.data.isAdmin
		});
		if (!ok) {
			return c.json({ error: 'account-not-found' }, 404);
		}

		return c.json(loadPeople(db, config));
	});

	app.use('/api/bot/*', async (c, next) => {
		const provided = c.req.header('x-bot-secret') ?? '';
		if (!constantTimeEqual(provided, config.botSecret)) {
			return c.json({ error: 'unauthorized' }, 401);
		}
		await next();
	});

	app.post('/api/bot/start', async (c) => {
		const parsed = botUserSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-request' }, 400);
		}

		return c.json(startOnboarding(db, parsed.data));
	});

	app.post('/api/bot/invite', async (c) => {
		const parsed = inviteSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-request' }, 400);
		}

		const result = submitInvite(db, config, parsed.data);
		switch (result.status) {
			case 'invalid':
				return c.json(result, 401);
			case 'rate-limited':
				return c.json(result, 429);
			default:
				return c.json(result);
		}
	});

	app.post('/api/bot/group', async (c) => {
		const parsed = groupSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json({ error: 'invalid-request' }, 400);
		}

		const ok = chooseGroup(db, parsed.data);
		if (!ok) {
			return c.json({ error: 'onboarding-required' }, 404);
		}

		return c.json({ status: 'ready', group: parsed.data.group });
	});

	return app;
}

/** The real Telegram client; null when the OIDC credentials are absent. */
function defaultOidcClient(config: ApiConfig): OidcClient | null {
	return config.telegramOidc ? createTelegramOidcClient(config.telegramOidc) : null;
}

function sessionAccount(c: Context, db: SusaninDatabase, config: ApiConfig) {
	const token = getCookie(c, SESSION_COOKIE);
	const accountId = readSessionToken(config, token);
	if (!accountId) return undefined;
	return findAccountById(db, accountId);
}

/** The signed-in account, or the unauthorized response when there is none. */
function requireAccount(c: Context, db: SusaninDatabase, config: ApiConfig): Account | Response {
	const account = sessionAccount(c, db, config);
	return account ?? c.json({ error: 'unauthorized' }, 401);
}

/** A signed-in account that has chosen a group, or the refusal response. */
function requireGroupedLearner(
	c: Context,
	db: SusaninDatabase,
	config: ApiConfig
): GroupedLearner | Response {
	const account = requireAccount(c, db, config);
	if (account instanceof Response) return account;
	if (!isGroup(account.groupName)) return c.json({ error: 'group-required' }, 403);

	return { account, group: account.groupName };
}

/**
 * The authorization gate for every admin data route. Hiding a screen is never
 * the control: a direct call without an admin session is refused here. Returns
 * the refusal response, or null when the caller may proceed.
 */
function requireAdmin(c: Context, db: SusaninDatabase, config: ApiConfig): Response | null {
	const account = requireAccount(c, db, config);
	if (account instanceof Response) return account;
	if (!isAdminAccount(account, config)) {
		return c.json({ error: 'forbidden' }, 403);
	}
	return null;
}

/** The admin SPA's URL, with an optional login outcome the shell can explain. */
function adminLanding(config: ApiConfig, error?: string): string {
	const url = new URL(config.adminAppUrl);
	if (error) url.searchParams.set('error', error);
	return url.toString();
}

function setSessionCookie(c: Context, config: ApiConfig, accountId: number): void {
	setCookie(c, SESSION_COOKIE, createSessionToken(config, accountId), {
		path: '/api',
		httpOnly: true,
		sameSite: 'Lax',
		secure: config.cookieSecure,
		maxAge: config.sessionTtlSeconds
	});
}

async function readJson(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch {
		return null;
	}
}

/** Parses a route id; anything that is not a positive whole number is invalid. */
function routeId(value: string): number | undefined {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}
