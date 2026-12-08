/** The provider's public OpenAI-compatible endpoint; overridable for tests and proxies. */
export const DEFAULT_DEEPSEEK_API_BASE = 'https://api.deepseek.com';

const MODEL = 'deepseek-flash';
const REQUEST_TIMEOUT_MS = 120_000;
/** Per-Topic transport budget: the fourth error crashes; backoff after errors 1–3. */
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
 * The six-Field authoring instructions. The prompt names json, shows the exact
 * six-field JSON shape, and carries the rules the PRD fixes: the Brief is
 * authoritative, the web fills askable gaps only, the Brief wins conflicts,
 * askable-but-unfound stays unwritten, unaskable is marked not applicable, Who
 * describes the person, citations are stripped, English only, 200-char soft aim.
 */
export const FIELD_SYSTEM_PROMPT = `You author the six Fields (what, when, where, why, who, how) for one Topic of a coach tour. Reply in English with only a json object.

Rules:
- The Brief text in the user message is authoritative. Ground every answer in it first.
- Search the web only to fill askable Fields the Brief does not answer. If a web source conflicts with the Brief, the Brief wins.
- Answer each Field as concisely as possible: aim for at most 200 characters per Field.
- An askable Field you cannot find an answer for stays unwritten: {}.
- A Field that is unaskable for this Topic (it makes no sense to ask) is marked not applicable: {"notApplicable": true}.
- When the Topic is a person, "who" describes that person, not the author, builder or owner of a place. "where" is about person's settelment and activity locations; "when" is a life span and bio milestones; "what" is about major deeds with dates; "why" is about the person's major motivations; "how" describes the person's character and how people perceived the person;
- When the Topic is a geosocial/historical subject (like sports in city), not a building or person, list concise facts in respond to the questions: "who" lists remarkable persons and their achievements; "when" marks range of the subject being effective and major milestones; "why" motivates the subject existence in historical context; "where" lists remarkable locations and events connected; "when" lists major milestones with dates, it is okay to intersect them with "where" dates; "how" is about what special there is about the topic in the exact city/location;
- Strip search citations from every answer; return plain facts only.
- Return exactly the six keys what, when, where, why, who, how. Example json shape:
{"what":{"text":"A concise fact."},"when":{"text":"A concise date."},"where":{},"why":{"notApplicable":true},"who":{"notApplicable":true},"how":{"text":"A concise method."}}`;

/** The user message: the Section, the Topic name and its full Brief text. */
export function topicUserPrompt(input: {
	sectionNumber: number;
	sectionName: string;
	topicName: string;
	briefText: string;
}): string {
	return [
		`Section ${input.sectionNumber} – ${input.sectionName}`,
		`Topic: ${input.topicName}`,
		'',
		'Brief text:',
		input.briefText
	].join('\n');
}

/**
 * One sequential chat-completions call carrying the Topic's Brief text, with the
 * per-Topic transport failure budget: any HTTP error code, connection failure or
 * timeout is retried with 2s/4s/8s backoff honoring Retry-After; the fourth error
 * crashes the run. The counter is per call, so it resets for each new Topic. Uses
 * deepseek-flash at the default reasoning effort with thinking enabled and the
 * provider's server-side web-search tool. The response format stays text — the
 * API forbids json_object beside its tools — so the system prompt enforces the
 * JSON-only reply. Returns the raw message content; the caller parses and maps
 * the Fields.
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
