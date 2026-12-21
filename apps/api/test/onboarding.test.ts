import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { openDatabase } from '../src/db';
import { accounts } from '../src/db/schema';
import { provisionFixtureContent } from './cli-helpers';
import {
	BASE_NOW,
	botHeaders,
	botInvite,
	botStart,
	createTestApi,
	getHome,
	onboardLearner,
	signIn,
	testConfig
} from './helpers';

describe('bot onboarding over HTTP', () => {
	it('asks an unknown account for the invite code', async () => {
		const api = createTestApi();

		const response = await botStart(api, { telegramId: 5001, firstName: 'Mei' });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ stage: 'awaiting-invite' });
		api.close();
	});

	it('rejects a wrong code and remembers the failure without creating an account', async () => {
		const api = createTestApi();

		const rejected = await botInvite(api, {
			telegramId: 5002,
			firstName: 'Mei',
			code: 'not-the-code'
		});

		expect(rejected.status).toBe(401);
		expect(await rejected.json()).toEqual({ status: 'invalid' });

		const start = await botStart(api, { telegramId: 5002, firstName: 'Mei' });
		expect(await start.json()).toEqual({ stage: 'awaiting-invite' });
		api.close();
	});

	it('creates a ready account immediately on the configured code', async () => {
		const api = createTestApi();

		const joined = await botInvite(api, {
			telegramId: 5003,
			firstName: 'Mei',
			code: api.config.inviteCode
		});
		expect(joined.status).toBe(200);
		expect(await joined.json()).toEqual({ status: 'joined' });

		const ready = await botStart(api, { telegramId: 5003, firstName: 'Mei' });
		expect(ready.status).toBe(200);
		expect(await ready.json()).toEqual({ stage: 'ready' });

		const { response: signedIn, cookie } = await signIn(api, {
			telegramId: 5003,
			firstName: 'Mei'
		});
		expect(signedIn.status).toBe(200);

		const home = await getHome(api, cookie);
		expect(home.status).toBe(200);
		expect(((await home.json()) as { account: { firstName: string } }).account).toEqual({
			firstName: 'Mei'
		});
		api.close();
	});

	it('treats existing accounts with or without a previous group as ready', async () => {
		const api = createTestApi();
		api.db
			.insert(accounts)
			.values([
				{
					telegramId: 5011,
					displayName: 'Previously Grouped',
					groupName: 'C',
					createdAt: BASE_NOW
				},
				{
					telegramId: 5012,
					displayName: 'Never Grouped',
					groupName: null,
					createdAt: BASE_NOW
				}
			])
			.run();

		for (const input of [
			{ telegramId: 5011, firstName: 'Previously Grouped' },
			{ telegramId: 5012, firstName: 'Never Grouped' }
		]) {
			const response = await botStart(api, input);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ stage: 'ready' });
		}
		api.close();
	});

	it('has no group-choice bot endpoint', async () => {
		const api = createTestApi();
		const joined = await botInvite(api, {
			telegramId: 5003,
			firstName: 'Mei',
			code: api.config.inviteCode
		});
		expect(joined.status).toBe(200);

		const response = await api.app.request('/api/bot/group', {
			method: 'POST',
			headers: botHeaders(api.config),
			body: JSON.stringify({ telegramId: 5003, group: 'C' })
		});

		expect(response.status).toBe(404);
		api.close();
	});

	it('skips the code for a known account after the API restarts', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'susanin-onboarding-'));
		const file = join(directory, 'test.db');
		const config = testConfig({ databaseFile: file, now: () => BASE_NOW });

		const first = openDatabase(file);
		provisionFixtureContent(first.db);
		const firstApp = createApp({ db: first.db, config });
		await firstApp.request('/api/bot/invite', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-bot-secret': config.botSecret },
			body: JSON.stringify({ telegramId: 5004, firstName: 'Mei', code: config.inviteCode })
		});
		first.close();

		const second = openDatabase(file);
		const secondApp = createApp({ db: second.db, config });
		const response = await secondApp.request('/api/bot/start', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-bot-secret': config.botSecret },
			body: JSON.stringify({ telegramId: 5004, firstName: 'Mei' })
		});

		expect(await response.json()).toEqual({ stage: 'ready' });
		second.close();
	});

	it('refuses further attempts after twenty failures in an hour, then allows a correct code later', async () => {
		let now = BASE_NOW;
		const api = createTestApi({ now: () => now });

		for (let attempt = 0; attempt < 20; attempt += 1) {
			const response = await botInvite(api, {
				telegramId: 5005,
				firstName: 'Mei',
				code: `wrong-${attempt}`
			});
			expect(response.status).toBe(401);
		}

		const refused = await botInvite(api, {
			telegramId: 5005,
			firstName: 'Mei',
			code: api.config.inviteCode
		});
		expect(refused.status).toBe(429);
		expect(await refused.json()).toEqual({ status: 'rate-limited' });

		now += 60 * 60 * 1000 + 1;

		const allowed = await botInvite(api, {
			telegramId: 5005,
			firstName: 'Mei',
			code: api.config.inviteCode
		});
		expect(allowed.status).toBe(200);
		expect(await allowed.json()).toEqual({ status: 'joined' });
		api.close();
	});

	it('rejects bot routes without the bot secret', async () => {
		const api = createTestApi();

		const response = await api.app.request('/api/bot/start', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ telegramId: 5006, firstName: 'Mei' })
		});

		expect(response.status).toBe(401);
		api.close();
	});

	it('completes Onboarding on an empty database: empty home, no cards', async () => {
		const api = createTestApi({}, { content: null });

		const joined = await onboardLearner(api, { telegramId: 5007, firstName: 'Mei' });
		expect(joined.ok).toBe(true);

		const { cookie } = await signIn(api, { telegramId: 5007, firstName: 'Mei' });

		const home = await getHome(api, cookie);
		expect(home.status).toBe(200);
		expect(await home.json()).toEqual({
			account: { firstName: 'Mei' },
			sections: [],
			totalSections: 0
		});

		const list = await api.app.request('/api/sections', { headers: { cookie } });
		expect(list.status).toBe(200);
		expect(((await list.json()) as { sections: unknown[] }).sections).toEqual([]);

		const run = await api.app.request('/api/runs/learn-new', { headers: { cookie } });
		expect(run.status).toBe(200);
		expect(await run.json()).toEqual({ kind: 'learn-new', cards: [] });
		api.close();
	});
});
