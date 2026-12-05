import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One request the fake server received, for asserting the wire contract. */
export type RecordedRequest = {
	method: string | undefined;
	url: string | undefined;
	headers: Record<string, string | string[] | undefined>;
	body: Record<string, unknown> | null;
};

/** A scripted reply: message content, a full body override, an HTTP status, headers, or a connection reset. */
export type FakeReply = {
	status?: number;
	content?: string;
	body?: unknown;
	headers?: Record<string, string>;
	reset?: boolean;
};

export type FakeDeepSeek = {
	apiBase: string;
	requests: RecordedRequest[];
	close: () => Promise<void>;
};

/** The env overrides that point the CLI at a fake server with a test key. */
export function deepSeekEnv(apiBase: string): NodeJS.ProcessEnv {
	return { DEEPSEEK_API_BASE: apiBase, DEEPSEEK_API_KEY: 'test-key' };
}

/** A valid six-Field answer with a distinguishable what text. */
export function sixFieldReply(what: string): FakeReply {
	return {
		content: JSON.stringify({
			what: { text: what },
			when: {},
			where: {},
			why: { notApplicable: true },
			who: { notApplicable: true },
			how: {}
		})
	};
}

/** The user prompt of each recorded request, in call order. */
export function userPrompts(fake: FakeDeepSeek | null): string[] {
	return (fake?.requests ?? []).map((request) => {
		const messages = (request.body as { messages?: Array<{ role: string; content: string }> }).messages ?? [];
		return messages.find((message) => message.role === 'user')?.content ?? '';
	});
}

/**
 * A local HTTP server standing in for DeepSeek, injected through
 * DEEPSEEK_API_BASE. Replies are scripted in order; the last repeats once
 * exhausted. No live API is ever contacted. Prior art: the bot's local Bot API
 * server pattern.
 */
export async function startFakeDeepSeek(replies: FakeReply[]): Promise<FakeDeepSeek> {
	const requests: RecordedRequest[] = [];
	let index = 0;
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk));
		req.on('end', () => {
			const raw = Buffer.concat(chunks).toString('utf8');
			let body: Record<string, unknown> | null = null;
			try {
				body = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				body = null;
			}
			requests.push({ method: req.method, url: req.url, headers: req.headers, body });
			const reply = replies[Math.min(index, replies.length - 1)] ?? {};
			index += 1;
			// A connection reset: destroy the socket so the client's fetch fails
			// at the transport level, exercising the retry budget.
			if (reply.reset) {
				req.socket.destroy();
				return;
			}
			const payload =
				reply.body ?? { choices: [{ message: { content: reply.content ?? '{}' } }] };
			res.writeHead(reply.status ?? 200, {
				'content-type': 'application/json',
				...(reply.headers ?? {})
			});
			res.end(JSON.stringify(payload));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as AddressInfo).port;
	return {
		apiBase: `http://127.0.0.1:${port}`,
		requests,
		close: () => new Promise<void>((resolve) => server.close(() => resolve()))
	};
}
