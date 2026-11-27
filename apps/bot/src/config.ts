import { resolveWebAppTarget, type WebAppTarget } from './web-app';

export type Config = {
	/** BotFather token; also used by a local Bot API server. */
	token: string;
	/** Root of the Telegram Bot API: https://api.telegram.org, or a local server. */
	apiBase: string;
	/** Root of the Susanin API that owns accounts, groups and content. */
	serviceUrl: string;
	/** Shared secret the bot presents to the Susanin API's internal routes. */
	serviceSecret: string;
	/** Mini App URL and the kind of button Telegram will accept for it. */
	webApp: WebAppTarget;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const token = required(env, 'TELEGRAM_BOT_TOKEN');
	const serviceSecret = required(env, 'BOT_API_SECRET');
	const webAppUrl = required(env, 'WEBAPP_URL');

	let webApp: WebAppTarget;
	try {
		webApp = resolveWebAppTarget(webAppUrl);
	} catch {
		throw new Error('WEBAPP_URL must be a valid absolute URL, for example http://localhost:5173/learn/');
	}

	if (webApp.kind === 'browser') {
		console.warn(
			'WEBAPP_URL cannot open a Telegram Mini App. Telegram accepts only a public HTTPS URL in buttons; the bot will send a plain browser button instead. Use an HTTPS tunnel URL when you need Telegram initData.'
		);
	}

	return {
		token,
		apiBase: (env.TELEGRAM_API_BASE?.trim() || 'https://api.telegram.org').replace(/\/+$/, ''),
		serviceUrl: (env.API_URL?.trim() || 'http://localhost:3000').replace(/\/+$/, ''),
		serviceSecret,
		webApp
	};
}

function required(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) {
		throw new Error(`${name} is required. Copy .env.example to .env and fill it in.`);
	}
	return value;
}
