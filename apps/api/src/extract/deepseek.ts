/** The provider's public OpenAI-compatible endpoint; overridable for tests and proxies. */
export const DEFAULT_DEEPSEEK_API_BASE = 'https://api.deepseek.com';

const MODEL = 'deepseek-flash';
const REQUEST_TIMEOUT_MS = 120_000;
/** Transport failure budget: the fourth error crashes; backoff after errors 1–3. */
const MAX_TRANSPORT_ATTEMPTS = 4;
const BACKOFF_MS = [2000, 4000, 8000];

/** A DeepSeek call failed at the transport, HTTP or response-shape level. */
export class DeepSeekError extends Error {
	/** Server-requested delay (ms) from Retry-After, when present, for the retry budget. */
	retryAfterMs?: number;
	constructor(message: string, retryAfterMs?: number) {
		super(message);
		this.name = 'DeepSeekError';
		this.retryAfterMs = retryAfterMs;
	}
}

export type DeepSeekConfig = { apiBase: string; apiKey: string };

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/**
 * Reads the DeepSeek settings from the environment: the key is required, the
 * base URL defaults to the provider's public endpoint. The same pattern as the
 * bot's TELEGRAM_API_BASE override.
 */
export function deepSeekConfigFromEnv(env: NodeJS.ProcessEnv): DeepSeekConfig {
	const apiKey = env.DEEPSEEK_API_KEY?.trim();
	if (!apiKey) {
		throw new DeepSeekError(
			'DEEPSEEK_API_KEY is required. Copy .env.example to .env and fill it in.'
		);
	}
	const apiBase = (env.DEEPSEEK_API_BASE?.trim() || DEFAULT_DEEPSEEK_API_BASE).replace(/\/+$/, '');
	return { apiBase, apiKey };
}

/**
 * One sequential chat-completions call with the transport failure budget: any
 * HTTP error code, connection failure or timeout is retried with 2s/4s/8s
 * backoff honoring Retry-After; the fourth error crashes the run. Uses
 * deepseek-flash at the default reasoning effort with thinking enabled and the
 * provider's server-side web-search tool. The response format stays text — the
 * API forbids json_object beside its tools — so the caller's system prompt
 * enforces the JSON-only reply. Returns the raw message content.
 */
export async function requestCompletion(
	config: DeepSeekConfig,
	messages: ChatMessage[]
): Promise<string> {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await attemptCompletion(config, messages);
		} catch (error) {
			const failure =
				error instanceof DeepSeekError
					? error
					: new DeepSeekError(`DeepSeek request failed: ${error instanceof Error ? error.message : String(error)}`);
			if (attempt === MAX_TRANSPORT_ATTEMPTS - 1) throw failure;
			await sleep(failure.retryAfterMs ?? BACKOFF_MS[attempt]);
		}
	}
}

/** A single transport attempt: fetch, HTTP status check, and message-content read. */
async function attemptCompletion(config: DeepSeekConfig, messages: ChatMessage[]): Promise<string> {
	let response: Response;
	try {
		response = await fetch(`${config.apiBase}/chat/completions`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${config.apiKey}`
			},
			body: JSON.stringify({
				model: MODEL,
				messages,
				thinking: { type: 'enabled' },
				tools: [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }],
				// The API rejects json_object beside its server-side tools; only
				// text is allowed. The system prompt enforces the JSON-only reply.
				response_format: { type: 'text' },
				stream: false
			}),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
	} catch (error) {
		throw new DeepSeekError(
			`DeepSeek request failed: ${error instanceof Error ? error.message : String(error)}`
		);
	}

	if (!response.ok) {
		throw new DeepSeekError(`DeepSeek returned HTTP ${response.status}.`, retryAfterMs(response));
	}

	const body = (await response.json().catch(() => null)) as {
		choices?: Array<{ message?: { content?: unknown } }>;
	} | null;
	const content = body?.choices?.[0]?.message?.content;
	if (typeof content !== 'string') {
		throw new DeepSeekError('DeepSeek returned no message content.');
	}
	return content;
}

/** Retry-After in milliseconds when the server sends a delta-seconds value. */
function retryAfterMs(response: Response): number | undefined {
	const header = response.headers.get('retry-after');
	if (header === null) return undefined;
	const seconds = Number(header);
	return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
