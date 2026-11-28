export const defaultLearnPort = 5173;

/**
 * Resolves the learner dev server port from the shared `LEARN_PORT` setting.
 *
 * The port is deliberately strict: a busy port must fail the command instead of
 * letting Vite quietly move to the next free one. The tunnel reads the same
 * value, so a silent move would leave it forwarding to nothing.
 */
export function learnDevServer(value: string | undefined): {
	port: number;
	strictPort: true;
} {
	return { port: parseLearnPort(value), strictPort: true };
}

function parseLearnPort(value: string | undefined): number {
	if (value === undefined) {
		return defaultLearnPort;
	}

	const trimmed = value.trim();
	if (!/^\d+$/.test(trimmed)) {
		throw new Error(
			`LEARN_PORT must be a whole number between 1 and 65535, got ${JSON.stringify(value)}.`
		);
	}

	const port = Number(trimmed);
	if (port < 1 || port > 65535) {
		throw new Error(
			`LEARN_PORT must be a whole number between 1 and 65535, got ${JSON.stringify(value)}.`
		);
	}

	return port;
}
