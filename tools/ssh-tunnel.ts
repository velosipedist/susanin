import { createConnection } from 'node:net';
import { errorMessage } from './errors';

export type TunnelConfig = {
	/** Local learner dev server port, shared with apps/learn (LEARN_PORT). */
	learnPort: number;
	/** Loopback port on the VPS that nginx proxies the public URL to. */
	remotePort: number;
	/** Public HTTPS URL of the learner app, used by the bot and startup checks. */
	publicUrl: URL;
	/** SSH alias or user@host of the VPS that owns the reverse proxy. */
	sshHost: string;
};

const DEFAULT_LEARN_PORT = 5173;
const REQUIRED_HINT = 'Copy .env.example to .env and fill it in.';

export function loadTunnelConfig(env: NodeJS.ProcessEnv = process.env): TunnelConfig {
	return {
		learnPort: parseLearnPort(env.LEARN_PORT),
		remotePort: parseRequiredPort(env.WEBAPP_TUNNEL_PORT, 'WEBAPP_TUNNEL_PORT'),
		publicUrl: parsePublicUrl(env.WEBAPP_TUNNEL_URL),
		sshHost: parseSshHost(env.TUNNEL_SSH_HOST)
	};
}

/** Environment layered onto the dev stack for the tunnel run. */
export function tunnelEnv(config: TunnelConfig): NodeJS.ProcessEnv {
	return {
		WEBAPP_URL: config.publicUrl.href,
		DEV_AUTH: 'false',
		LEARN_PORT: String(config.learnPort)
	};
}

/**
 * The SSH reverse forward that exposes only the learner dev server. The remote
 * bind is explicit loopback so nginx can reach it without opening the port to
 * the internet.
 */
export function sshForwardArgs(config: TunnelConfig): string[] {
	return [
		'-N',
		'-T',
		'-o',
		'ExitOnForwardFailure=yes',
		'-o',
		'ConnectTimeout=10',
		'-o',
		'ServerAliveInterval=15',
		'-o',
		'ServerAliveCountMax=3',
		'-R',
		`127.0.0.1:${config.remotePort}:127.0.0.1:${config.learnPort}`,
		config.sshHost
	];
}

/** Polling knobs shared by the startup checks. */
export type RetryOptions = {
	/** How long to keep retrying before giving up. */
	timeoutMs?: number;
	intervalMs?: number;
	delay?: (ms: number) => Promise<void>;
	now?: () => number;
};

export type TunnelCheckOptions = RetryOptions & {
	fetch?: typeof fetch;
};

/**
 * Verify the public URL serves the learner app and that the dev sign-in route
 * stayed disabled. Retries while the tunnel or API is still coming up; a live
 * dev route fails immediately.
 */
export async function verifyTunnel(
	config: TunnelConfig,
	options: TunnelCheckOptions = {}
): Promise<void> {
	const fetchImpl = options.fetch ?? fetch;
	const timeoutMs = options.timeoutMs ?? 30_000;
	const intervalMs = options.intervalMs ?? 500;
	const delay = options.delay ?? sleep;
	const now = options.now ?? Date.now;
	const deadline = now() + timeoutMs;

	for (;;) {
		try {
			await checkOnce(config, fetchImpl);
			return;
		} catch (error) {
			if (error instanceof NonRetryableTunnelError) {
				throw error;
			}
			if (now() >= deadline) {
				throw error;
			}
			await delay(intervalMs);
		}
	}
}

/** A check failure that retrying cannot fix, so the run must stop. */
class NonRetryableTunnelError extends Error {}

async function checkOnce(config: TunnelConfig, fetchImpl: typeof fetch): Promise<void> {
	const hint = nginxHint(config);

	let publicResponse: Response;
	try {
		publicResponse = await fetchImpl(config.publicUrl, { method: 'GET', redirect: 'manual' });
	} catch (error) {
		throw new Error(
			`Could not reach ${config.publicUrl.href}: ${errorMessage(error)}. ${hint}`
		);
	}

	if (publicResponse.status < 200 || publicResponse.status >= 400) {
		throw new Error(
			`${config.publicUrl.href} returned ${publicResponse.status} instead of 2xx/3xx. ${hint}`
		);
	}

	const devSessionUrl = new URL('/api/dev/session', config.publicUrl);
	let devSessionResponse: Response;
	try {
		devSessionResponse = await fetchImpl(devSessionUrl, {
			method: 'POST',
			redirect: 'manual'
		});
	} catch (error) {
		throw new Error(
			`Could not reach ${devSessionUrl.href}: ${errorMessage(error)}. ${hint}`
		);
	}

	if (devSessionResponse.status === 200) {
		throw new NonRetryableTunnelError(
			`POST ${devSessionUrl.href} returned 200, so DEV_AUTH is on through the tunnel. ` +
				'The tunnel run forces DEV_AUTH=false; restart with pnpm full-stack --dev --with-ssh-tunnel ' +
				'and check that .env does not override it. ' +
				`Also check that nginx for ${config.publicUrl.host} proxies /api to ` +
				`127.0.0.1:${config.remotePort} instead of serving the learner SPA.`
		);
	}

	if (devSessionResponse.status !== 404) {
		throw new Error(
			`POST ${devSessionUrl.href} returned ${devSessionResponse.status} instead of 404. ${hint}`
		);
	}
}

function nginxHint(config: TunnelConfig): string {
	return (
		`Check the VPS/nginx setup: ${config.publicUrl.host} on ${config.sshHost} must serve HTTPS ` +
		`and proxy to 127.0.0.1:${config.remotePort}, and the SSH forward ` +
		`127.0.0.1:${config.remotePort} -> 127.0.0.1:${config.learnPort} must be up.`
	);
}

export type WaitForPortOptions = RetryOptions & {
	probe?: (port: number) => Promise<boolean>;
};

/** Wait until the learner dev server accepts connections on its loopback port. */
export async function waitForPort(port: number, options: WaitForPortOptions = {}): Promise<void> {
	const probe = options.probe ?? probePort;
	const timeoutMs = options.timeoutMs ?? 30_000;
	const intervalMs = options.intervalMs ?? 250;
	const delay = options.delay ?? sleep;
	const now = options.now ?? Date.now;
	const deadline = now() + timeoutMs;

	for (;;) {
		if (await probe(port)) {
			return;
		}
		if (now() >= deadline) {
			throw new Error(
				`The learner dev server did not open port ${port} in time. ` +
					`Check LEARN_PORT and the learner app logs.`
			);
		}
		await delay(intervalMs);
	}
}

export function probePort(port: number, timeoutMs = 1_000): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = createConnection({ host: '127.0.0.1', port });
		let settled = false;

		const finish = (open: boolean): void => {
			if (settled) {
				return;
			}
			settled = true;
			socket.destroy();
			resolve(open);
		};

		socket.once('connect', () => finish(true));
		socket.once('error', () => finish(false));
		socket.setTimeout(timeoutMs, () => finish(false));
	});
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseLearnPort(value: string | undefined): number {
	return value === undefined ? DEFAULT_LEARN_PORT : parsePort(value, 'LEARN_PORT');
}

function parseRequiredPort(value: string | undefined, name: string): number {
	if (!value?.trim()) {
		throw new Error(requiredHint(name));
	}
	return parsePort(value, name);
}

function parsePort(value: string, name: string): number {
	const trimmed = value.trim();
	const port = Number(trimmed);
	if (!/^\d+$/.test(trimmed) || port < 1 || port > 65535) {
		throw new Error(
			`${name} must be a whole number between 1 and 65535, got ${JSON.stringify(value)}.`
		);
	}
	return port;
}

function requiredHint(name: string): string {
	return `${name} is required when using --with-ssh-tunnel. ${REQUIRED_HINT}`;
}

function parsePublicUrl(value: string | undefined): URL {
	const trimmed = value?.trim();
	if (!trimmed) {
		throw new Error(requiredHint('WEBAPP_TUNNEL_URL'));
	}

	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error(`WEBAPP_TUNNEL_URL must be an HTTPS URL, got ${JSON.stringify(value)}.`);
	}

	if (url.protocol !== 'https:') {
		throw new Error(`WEBAPP_TUNNEL_URL must be an HTTPS URL, got ${JSON.stringify(value)}.`);
	}

	return url;
}

function parseSshHost(value: string | undefined): string {
	const trimmed = value?.trim();
	if (!trimmed) {
		throw new Error(requiredHint('TUNNEL_SSH_HOST'));
	}

	if (trimmed.startsWith('-') || !/^[A-Za-z0-9_.@:-]+$/.test(trimmed)) {
		throw new Error(
			`TUNNEL_SSH_HOST must be an SSH alias or user@host, got ${JSON.stringify(value)}.`
		);
	}

	return trimmed;
}
