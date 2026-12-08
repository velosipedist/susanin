import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	loadTunnelConfig,
	sshForwardArgs,
	verifyTunnel,
	waitForPort,
	type TunnelConfig
} from './ssh-tunnel';

const validEnv = {
	LEARN_PORT: '6001',
	WEBAPP_TUNNEL_URL: 'https://localhost.konev.hk/learn/',
	WEBAPP_TUNNEL_PORT: '5180',
	TUNNEL_SSH_HOST: 'prod-root'
};

const config: TunnelConfig = {
	learnPort: 6001,
	remotePort: 5180,
	publicUrl: new URL('https://localhost.konev.hk/learn/'),
	sshHost: 'prod-root'
};

function response(status: number): Response {
	return new Response(null, { status });
}

function healthOk(): Response {
	return new Response(JSON.stringify({ ok: true }), {
		status: 200,
		headers: { 'content-type': 'application/json' }
	});
}

test('reads the learner port, public URL, remote port and SSH host', () => {
	const loaded = loadTunnelConfig(validEnv);

	assert.equal(loaded.learnPort, 6001);
	assert.equal(loaded.remotePort, 5180);
	assert.equal(loaded.publicUrl.href, 'https://localhost.konev.hk/learn/');
	assert.equal(loaded.sshHost, 'prod-root');
});

test('LEARN_PORT falls back to 5173 when it is not set', () => {
	assert.equal(loadTunnelConfig({ ...validEnv, LEARN_PORT: undefined }).learnPort, 5173);
});

test('the tunnel settings must be present', () => {
	for (const name of ['WEBAPP_TUNNEL_URL', 'WEBAPP_TUNNEL_PORT', 'TUNNEL_SSH_HOST']) {
		const env = { ...validEnv, [name]: undefined };
		assert.throws(
			() => loadTunnelConfig(env),
			new RegExp(`${name} is required when using --with-ssh-tunnel`),
			`expected ${name} to be required`
		);
	}
});

test('invalid tunnel settings fail with the setting name', () => {
	const cases: Array<[string, string, RegExp]> = [
		['LEARN_PORT', '0', /LEARN_PORT must be a whole number/],
		['LEARN_PORT', '', /LEARN_PORT must be a whole number/],
		['LEARN_PORT', '65536', /LEARN_PORT must be a whole number/],
		['LEARN_PORT', '5173.5', /LEARN_PORT must be a whole number/],
		['WEBAPP_TUNNEL_PORT', 'not-a-port', /WEBAPP_TUNNEL_PORT must be a whole number/],
		['WEBAPP_TUNNEL_URL', 'http://localhost.konev.hk/learn/', /WEBAPP_TUNNEL_URL must be an HTTPS URL/],
		['WEBAPP_TUNNEL_URL', 'not a url', /WEBAPP_TUNNEL_URL must be an HTTPS URL/],
		['TUNNEL_SSH_HOST', '-oProxyCommand=bad', /TUNNEL_SSH_HOST must be an SSH alias or user@host/],
		['TUNNEL_SSH_HOST', 'user name', /TUNNEL_SSH_HOST must be an SSH alias or user@host/]
	];

	for (const [name, value, pattern] of cases) {
		assert.throws(
			() => loadTunnelConfig({ ...validEnv, [name]: value }),
			pattern,
			`expected ${name}=${JSON.stringify(value)} to be rejected`
		);
	}
});

test('SSH forwards the learner port to the VPS loopback port', () => {
	const args = sshForwardArgs(config);

	assert.ok(args.includes('ExitOnForwardFailure=yes'));
	assert.ok(args.includes('ConnectTimeout=10'));
	assert.ok(args.includes('ServerAliveInterval=15'));
	assert.ok(args.includes('ServerAliveCountMax=3'));

	const forward = args.indexOf('-R');
	assert.equal(args[forward + 1], '127.0.0.1:5180:127.0.0.1:6001');
	assert.equal(args.at(-1), 'prod-root');
});

test('the public URL check accepts 2xx and 3xx responses and a healthy API', async () => {
	for (const status of [200, 204, 302]) {
		const calls: string[] = [];
		const fetchImpl: typeof fetch = async (input, init) => {
			calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
			return String(input).endsWith('/api/health') ? healthOk() : response(status);
		};

		await verifyTunnel(config, { fetch: fetchImpl, timeoutMs: 0 });

		assert.deepEqual(calls, [
			'GET https://localhost.konev.hk/learn/',
			'GET https://localhost.konev.hk/api/health'
		]);
	}
});

test('a non-2xx public URL names the nginx cause', async () => {
	const fetchImpl: typeof fetch = async () => response(502);

	await assert.rejects(
		verifyTunnel(config, { fetch: fetchImpl, timeoutMs: 0, intervalMs: 1 }),
		(error: Error) =>
			/502/.test(error.message) &&
			/nginx/.test(error.message) &&
			/127\.0\.0\.1:5180/.test(error.message)
	);
});

test('an unreachable public URL names the nginx cause', async () => {
	const fetchImpl: typeof fetch = async () => {
		throw new Error('getaddrinfo ENOTFOUND');
	};

	await assert.rejects(
		verifyTunnel(config, { fetch: fetchImpl, timeoutMs: 0, intervalMs: 1 }),
		(error: Error) => /nginx/.test(error.message) && /prod-root/.test(error.message)
	);
});

test('a 200 health response that is not the API ok fails immediately', async () => {
	let healthAttempts = 0;
	const fetchImpl: typeof fetch = async (input) => {
		if (String(input).endsWith('/api/health')) {
			healthAttempts += 1;
			// nginx serving the learner SPA for /api answers 200 with HTML.
			return new Response('<html></html>', { status: 200 });
		}
		return response(200);
	};

	await assert.rejects(
		verifyTunnel(config, {
			fetch: fetchImpl,
			timeoutMs: 100,
			intervalMs: 10,
			now: () => 0,
			delay: async () => {}
		}),
		(error: Error) => /health ok/.test(error.message) && /nginx/.test(error.message)
	);
	assert.equal(healthAttempts, 1);
});

test('a non-200 health response names the nginx cause', async () => {
	const fetchImpl: typeof fetch = async (input) =>
		String(input).endsWith('/api/health') ? response(503) : response(200);

	await assert.rejects(
		verifyTunnel(config, { fetch: fetchImpl, timeoutMs: 0, intervalMs: 1 }),
		(error: Error) => /503/.test(error.message) && /nginx/.test(error.message)
	);
});

test('the startup checks retry until the tunnel is ready', async () => {
	let clock = 0;
	let publicAttempts = 0;
	const fetchImpl: typeof fetch = async (input) => {
		if (!String(input).endsWith('/api/health')) {
			publicAttempts += 1;
			return response(publicAttempts === 1 ? 502 : 200);
		}
		return healthOk();
	};

	await verifyTunnel(config, {
		fetch: fetchImpl,
		timeoutMs: 100,
		intervalMs: 10,
		now: () => clock,
		delay: async (ms) => {
			clock += ms;
		}
	});

	assert.equal(publicAttempts, 2);
});

test('waitForPort retries until the learner port accepts connections', async () => {
	let clock = 0;
	let attempts = 0;

	await waitForPort(6001, {
		probe: async () => {
			attempts += 1;
			return attempts === 3;
		},
		timeoutMs: 100,
		intervalMs: 10,
		now: () => clock,
		delay: async (ms) => {
			clock += ms;
		}
	});

	assert.equal(attempts, 3);
});

test('waitForPort fails clearly when the learner port never opens', async () => {
	let clock = 0;

	await assert.rejects(
		waitForPort(6001, {
			probe: async () => false,
			timeoutMs: 25,
			intervalMs: 10,
			now: () => clock,
			delay: async (ms) => {
				clock += ms;
			}
		}),
		/learner dev server did not open port 6001.*LEARN_PORT/
	);
});
