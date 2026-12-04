/** The provider's public OpenAI-compatible endpoint; overridable for tests and proxies. */
export const DEFAULT_DEEPSEEK_API_BASE = 'https://api.deepseek.com';

const MODEL = 'deepseek-flash';
const REQUEST_TIMEOUT_MS = 120_000;

/** A DeepSeek call failed at the transport, HTTP or response-shape level. */
export class DeepSeekError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'DeepSeekError';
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
- When the Topic is a person, who describes that person, not the author, builder or owner of a place.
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
 * One sequential chat-completions call carrying the Topic's Brief text. Uses
 * deepseek-flash at the default reasoning effort with thinking enabled, the
 * provider's server-side web-search tool and json_object response format.
 * Returns the raw message content; the caller parses and maps the Fields.
 */
export async function requestCompletion(
	config: DeepSeekConfig,
	messages: ChatMessage[]
): Promise<string> {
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
				response_format: { type: 'json_object' },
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
		throw new DeepSeekError(`DeepSeek returned HTTP ${response.status}.`);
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
