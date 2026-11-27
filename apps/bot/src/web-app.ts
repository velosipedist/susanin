import type { InlineKeyboardButton, InlineKeyboardMarkup } from './telegram';

/** How the bot can open the learner app from a chat. */
export type WebAppTarget = {
	/** URL the Open button points at. */
	url: string;
	/** Telegram opens a Mini App only for a public HTTPS URL. */
	kind: 'mini-app' | 'browser';
};

function isLoopback(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Telegram rejects `localhost` in every inline keyboard URL, while it accepts
 * the loopback IP. The port and path stay as they are, so the Vite dev server
 * is still reachable from Telegram Desktop.
 */
function buttonUrl(parsed: URL): string {
	if (parsed.hostname.toLowerCase() === 'localhost') {
		parsed.hostname = '127.0.0.1';
	}
	return parsed.toString();
}

/**
 * A Web App button requires a public HTTPS URL. Any other URL still works as
 * a normal browser button, so a local development URL keeps `/start` working
 * instead of making Telegram reject the whole message.
 */
export function resolveWebAppTarget(rawUrl: string): WebAppTarget {
	const parsed = new URL(rawUrl);
	const kind =
		parsed.protocol === 'https:' && !isLoopback(parsed.hostname) ? 'mini-app' : 'browser';

	return { url: buttonUrl(parsed), kind };
}

export function openKeyboard(target: WebAppTarget): InlineKeyboardMarkup {
	const open: InlineKeyboardButton =
		target.kind === 'mini-app'
			? { text: 'Open Susanin', web_app: { url: target.url } }
			: { text: 'Open Susanin', url: target.url };

	return {
		inline_keyboard: [[open], [{ text: 'Change group', callback_data: 'change-group' }]]
	};
}
