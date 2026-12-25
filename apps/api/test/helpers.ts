import { createHmac } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { Hono } from 'hono';
import { expect } from 'vitest';
import { createApp } from '../src/app';
import type { OidcClient } from '../src/auth/oidc';
import { type ApiConfig } from '../src/config';
import { openDatabase, type SusaninDatabase } from '../src/db';
import { milestoneFields, milestones, topics, tours } from '../src/db/schema';
import { parseContent, type ContentFile } from '../src/content';
import { persistContent } from '../src/persist/persist';
import { expectEmptySchema, fixtureText } from './cli-helpers';

export const BASE_NOW = Date.UTC(2026, 4, 1, 12, 0, 0);

export type TestApi = {
	app: Hono;
	db: SusaninDatabase;
	config: ApiConfig;
	close(): void;
};

export function testConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
	return {
		sessionSecret: 'test-session-secret',
		botToken: '123456:test-bot-token',
		botSecret: 'test-bot-secret',
		inviteCode: 'susanin-test',
		adminIds: [],
		initDataMaxAgeSeconds: 300,
		sessionTtlSeconds: 3600,
		cookieSecure: false,
		instance: 'dev',
		databaseFile: ':memory:',
		port: 0,
		adminAppUrl: 'http://admin.test/admin/',
		telegramOidc: null,
		now: () => BASE_NOW,
		...overrides
	};
}

export function createTestApi(
	overrides: Partial<ApiConfig> = {},
	deps: { oidc?: OidcClient | null; content?: ContentFile | null } = {}
): TestApi {
	const { db, close } = openDatabase(':memory:');
	const content = deps.content === undefined ? parseContent(fixtureText) : deps.content;
	if (content) {
		persistContent({ db, content });
	}
	const config = testConfig(overrides);
	const app = createApp({ db, config, oidc: deps.oidc });
	return { app, db, config, close };
}

export function makeInitData(input: {
	botToken: string;
	user: { id: number; first_name: string; username?: string };
	authDateSeconds: number;
	queryId?: string;
}): string {
	const params = new URLSearchParams({
		query_id: input.queryId ?? 'AAH-test-query',
		user: JSON.stringify(input.user),
		auth_date: String(input.authDateSeconds)
	});

	const dataCheckString = [...params.entries()]
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([key, value]) => `${key}=${value}`)
		.join('\n');

	const secretKey = createHmac('sha256', 'WebAppData').update(input.botToken).digest();
	const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

	params.set('hash', hash);
	return params.toString();
}

export function botHeaders(config: ApiConfig): Record<string, string> {
	return { 'content-type': 'application/json', 'x-bot-secret': config.botSecret };
}

export async function botStart(
	api: TestApi,
	body: { telegramId: number; firstName: string }
): Promise<Response> {
	return api.app.request('/api/bot/start', {
		method: 'POST',
		headers: botHeaders(api.config),
		body: JSON.stringify(body)
	});
}

export async function botInvite(
	api: TestApi,
	body: { telegramId: number; firstName: string; code: string }
): Promise<Response> {
	return api.app.request('/api/bot/invite', {
		method: 'POST',
		headers: botHeaders(api.config),
		body: JSON.stringify(body)
	});
}

/** Onboards an Account through the bot's invite route. */
export async function onboardLearner(
	api: TestApi,
	input: { telegramId: number; firstName: string; code?: string }
): Promise<Response> {
	return botInvite(api, {
		telegramId: input.telegramId,
		firstName: input.firstName,
		code: input.code ?? api.config.inviteCode
	});
}

export function extractSessionCookie(response: Response): string {
	const setCookie = response.headers.get('set-cookie');
	if (!setCookie) throw new Error('The response did not set a session cookie.');
	const match = setCookie.match(/susanin_session=[^;]+/);
	if (!match) throw new Error(`No susanin_session in Set-Cookie: ${setCookie}`);
	return match[0];
}

/** Reads one cookie from a Set-Cookie header, for tests that need a second cookie. */
export function extractCookie(response: Response, name: string): string {
	const setCookie = response.headers.get('set-cookie');
	if (!setCookie) throw new Error('The response did not set any cookie.');
	const match = setCookie.match(new RegExp(`${name}=[^;]+`));
	if (!match) throw new Error(`No ${name} in Set-Cookie: ${setCookie}`);
	return match[0];
}

export async function signIn(
	api: TestApi,
	input: { telegramId: number; firstName: string }
): Promise<{ response: Response; cookie: string }> {
	const initData = makeInitData({
		botToken: api.config.botToken,
		user: { id: input.telegramId, first_name: input.firstName },
		authDateSeconds: Math.floor(api.config.now() / 1000)
	});

	const response = await api.app.request('/api/auth/telegram', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ initData })
	});

	return { response, cookie: response.ok ? extractSessionCookie(response) : '' };
}

export async function getHome(
	api: TestApi,
	cookie: string,
	alias = 'HARTCO-2026'
): Promise<Response> {
	return api.app.request(`/api/tours/${encodeURIComponent(alias)}`, {
		headers: { cookie }
	});
}

/** The internal id of a stored Tour, resolved by its exact alias. */
export function tourIdFor(api: TestApi, alias = 'HARTCO-2026'): number {
	const tour = api.db.select({ id: tours.id }).from(tours).where(eq(tours.alias, alias)).get();
	if (!tour) throw new Error(`No Tour ${alias} exists.`);
	return tour.id;
}

export type ApiRoute = {
	method: string;
	path: string;
	body?: unknown;
};

/** Sends one test request with an optional session cookie and JSON body. */
export async function callRoute(
	api: TestApi,
	route: ApiRoute,
	cookie?: string
): Promise<Response> {
	const headers: Record<string, string> = {};
	if (cookie !== undefined) headers.cookie = cookie;
	if (route.body !== undefined) headers['content-type'] = 'application/json';

	return api.app.request(route.path, {
		method: route.method,
		headers,
		...(route.body === undefined ? {} : { body: JSON.stringify(route.body) })
	});
}

/**
 * Asserts an empty migrated database is runnable through the real HTTP seam:
 * Onboarding completes and the learner Tour directory is empty with no Tour to open.
 */
export async function expectEmptySchemaStateIsRunnable(file: string): Promise<void> {
	const { db, close } = openDatabase(file);
	try {
		expectEmptySchema(db);
		const config = testConfig({ databaseFile: file });
		const app = createApp({ db, config });
		const api = { app, db, config, close };

		const joined = await onboardLearner(api, {
			telegramId: 6201,
			firstName: 'Mei'
		});
		expect(joined.ok).toBe(true);

		const { cookie } = await signIn(api, { telegramId: 6201, firstName: 'Mei' });
		const directory = await app.request('/api/tours', { headers: { cookie } });
		expect(directory.ok).toBe(true);
		expect(await directory.json()).toEqual({ tours: [] });

		const home = await getHome(api, cookie);
		expect(home.status).toBe(404);
	} finally {
		close();
	}
}

/** Onboards one learner and returns their session cookie. */
export async function cookieForLearner(
	api: TestApi,
	telegramId: number,
	firstName = 'Mei'
): Promise<string> {
	await onboardLearner(api, { telegramId, firstName });
	const { cookie } = await signIn(api, { telegramId, firstName });
	return cookie;
}

/** Finds the imported topic at one route position in a section. */
export function topicIn(
	api: TestApi,
	sectionNumber: number,
	position: number,
	alias = 'HARTCO-2026'
) {
	const topic = api.db
		.select()
		.from(topics)
		.where(and(eq(topics.tourId, tourIdFor(api, alias)), eq(topics.sectionNumber, sectionNumber)))
		.all()
		.find((candidate) => candidate.position === position);

	if (!topic) {
		throw new Error(`No topic in ${alias} at section ${sectionNumber}, position ${position}.`);
	}

	return topic;
}

/** Finds the first ordered Milestone of one stored Topic. */
export function milestoneForTopic(api: TestApi, topicId: number) {
	const milestone = api.db
		.select()
		.from(milestones)
		.where(eq(milestones.topicId, topicId))
		.orderBy(milestones.position)
		.get();
	if (!milestone) {
		throw new Error(`No Milestone exists for Topic ${topicId}.`);
	}
	return milestone;
}

/** Finds the first ordered Milestone of the Topic at one route position. */
export function milestoneIn(
	api: TestApi,
	sectionNumber: number,
	position: number,
	alias = 'HARTCO-2026'
) {
	return milestoneForTopic(api, topicIn(api, sectionNumber, position, alias).id);
}

function clearTopicFields(api: TestApi, topicIds: number[]): void {
	if (topicIds.length === 0) return;
	const milestoneIds = api.db
		.select({ id: milestones.id })
		.from(milestones)
		.where(inArray(milestones.topicId, topicIds))
		.all()
		.map((milestone) => milestone.id);
	if (milestoneIds.length === 0) return;
	api.db
		.update(milestoneFields)
		.set({ text: '', notApplicable: false })
		.where(inArray(milestoneFields.milestoneId, milestoneIds))
		.run();
}

/** Empties every field in one section, making it unfilled without deleting it. */
export function clearSectionFields(
	api: TestApi,
	sectionNumber: number,
	alias = 'HARTCO-2026'
): void {
	const topicIds = api.db
		.select({ id: topics.id })
		.from(topics)
		.where(and(eq(topics.tourId, tourIdFor(api, alias)), eq(topics.sectionNumber, sectionNumber)))
		.all()
		.map((topic) => topic.id);

	clearTopicFields(api, topicIds);
}

/** Empties every field in one Tour, making every section unfilled. */
export function clearAllFields(api: TestApi, alias = 'HARTCO-2026'): void {
	const topicIds = api.db
		.select({ id: topics.id })
		.from(topics)
		.where(eq(topics.tourId, tourIdFor(api, alias)))
		.all()
		.map((topic) => topic.id);

	clearTopicFields(api, topicIds);
}
