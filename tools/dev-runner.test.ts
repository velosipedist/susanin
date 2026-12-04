import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_PROCESSES,
	parseRunnerArgs,
	startDevStack,
	type SpawnFunction
} from './dev-runner';
import { FakeChild, captureOutput, fakeSpawn, tick } from './test-fakes';

function fakeSignals(): EventEmitter {
	return new EventEmitter();
}

test('starts the four app dev servers and nothing else', () => {
	assert.deepEqual(
		DEFAULT_PROCESSES.map((spec) => spec.name),
		['api', 'learn', 'admin', 'bot']
	);
	assert.ok(DEFAULT_PROCESSES.every((spec) => spec.command !== 'ssh'));
});

test('prefixes each child log line with its process name', async () => {
	const { spawn, spawned } = fakeSpawn();
	const signals = fakeSignals();
	const { output, text } = captureOutput();
	const stack = startDevStack({
		spawn,
		signals,
		output,
		kill: (child) => (child as FakeChild).emit('exit', 0, 'SIGTERM')
	});

	spawned[0].child.stdout.write('api ready\nsecond line\n');
	await tick();

	assert.match(text(), /^\[api\] api ready$/m);
	assert.match(text(), /^\[api\] second line$/m);

	signals.emit('SIGINT');
	await stack.done;
});

test('passes run-specific environment to every child', async () => {
	const envs: NodeJS.ProcessEnv[] = [];
	const spawn: SpawnFunction = (_command, _args, options) => {
		envs.push(options.env);
		return new FakeChild();
	};
	const signals = fakeSignals();
	const stack = startDevStack({
		spawn,
		signals,
		output: new PassThrough(),
		env: { WEBAPP_URL: 'https://localhost.konev.hk/learn/', LEARN_PORT: '6001' },
		kill: (child, signal) => (child as FakeChild).emit('exit', 0, signal)
	});

	assert.equal(envs.length, 4);
	assert.ok(envs.every((env) => env.WEBAPP_URL === 'https://localhost.konev.hk/learn/'));
	assert.ok(envs.every((env) => env.LEARN_PORT === '6001'));

	signals.emit('SIGINT');
	await stack.done;
});

test('a nonzero child exit stops the stack and propagates the code', async () => {
	const { spawn, spawned } = fakeSpawn();
	const signals = fakeSignals();
	const killed: string[] = [];
	const stack = startDevStack({
		spawn,
		signals,
		output: new PassThrough(),
		kill: (child, signal) => {
			killed.push(signal);
			(child as FakeChild).emit('exit', 0, signal);
		}
	});

	spawned[0].child.emit('exit', 7, null);

	assert.equal(await stack.done, 7);
	assert.deepEqual(killed, ['SIGTERM', 'SIGTERM', 'SIGTERM']);
});

test('Ctrl-C stops every child and exits with 130', async () => {
	const { spawn, spawned } = fakeSpawn();
	const signals = fakeSignals();
	const killed: string[] = [];
	const stack = startDevStack({
		spawn,
		signals,
		output: new PassThrough(),
		kill: (child, signal) => {
			killed.push(signal);
			(child as FakeChild).emit('exit', 0, signal);
		}
	});

	signals.emit('SIGINT');

	assert.equal(await stack.done, 130);
	assert.equal(killed.length, spawned.length);
	assert.ok(killed.every((signal) => signal === 'SIGTERM'));
});

test('a child that cannot start stops the stack with code 1', async () => {
	const { spawn, spawned } = fakeSpawn();
	const signals = fakeSignals();
	const stack = startDevStack({
		spawn,
		signals,
		output: new PassThrough(),
		kill: (child, signal) => (child as FakeChild).emit('exit', 0, signal)
	});

	spawned[2].child.emit('error', new Error('not found'));

	assert.equal(await stack.done, 1);
});

test('a child that ignores SIGTERM is killed after the timeout', async () => {
	const { spawn, spawned } = fakeSpawn();
	const signals = fakeSignals();
	const killed: string[] = [];
	const stack = startDevStack({
		spawn,
		signals,
		output: new PassThrough(),
		killTimeoutMs: 1,
		kill: (child, signal) => {
			killed.push(signal);
			if (signal === 'SIGKILL') {
				(child as FakeChild).emit('exit', null, 'SIGKILL');
			}
		}
	});

	signals.emit('SIGINT');

	assert.equal(await stack.done, 130);
	assert.equal(killed.length, spawned.length * 2);
	assert.ok(killed.slice(0, spawned.length).every((signal) => signal === 'SIGTERM'));
	assert.ok(killed.slice(spawned.length).every((signal) => signal === 'SIGKILL'));
});

test('the instance flag is required and the tunnel flag stays off unless asked for', () => {
	assert.deepEqual(parseRunnerArgs(['--dev']), { instance: 'dev', withSshTunnel: false });
	assert.deepEqual(parseRunnerArgs(['--prod']), { instance: 'prod', withSshTunnel: false });
	assert.deepEqual(parseRunnerArgs(['--dev', '--with-ssh-tunnel']), {
		instance: 'dev',
		withSshTunnel: true
	});
	assert.deepEqual(parseRunnerArgs(['--with-ssh-tunnel', '--prod']), {
		instance: 'prod',
		withSshTunnel: true
	});
});

test('a missing, doubled or conflicting instance flag is rejected', () => {
	assert.throws(() => parseRunnerArgs([]), /instance is required.*--dev or --prod/);
	assert.throws(
		() => parseRunnerArgs(['--with-ssh-tunnel']),
		/instance is required.*--dev or --prod/
	);
	assert.throws(() => parseRunnerArgs(['--dev', '--dev']), /exactly one of --dev or --prod/);
	assert.throws(() => parseRunnerArgs(['--dev', '--prod']), /exactly one of --dev or --prod/);
});

test('an unknown option is rejected', () => {
	assert.throws(() => parseRunnerArgs(['--dev', '--nope']), /Unknown option: --nope/);
});

test('the instance overlay reaches the API child through the env seam', async () => {
	const { spawn, spawned } = fakeSpawn();
	const signals = fakeSignals();
	const stack = startDevStack({
		spawn,
		signals,
		output: new PassThrough(),
		env: { SUSANIN_INSTANCE: 'prod' },
		kill: (child, signal) => (child as FakeChild).emit('exit', 0, signal)
	});

	const api = spawned.find((entry) => entry.args.includes('@susanin/api'));
	assert.ok(api, 'the API child was spawned');
	assert.equal(api.env.SUSANIN_INSTANCE, 'prod');
	assert.ok(spawned.every((entry) => entry.env.SUSANIN_INSTANCE === 'prod'));

	signals.emit('SIGINT');
	await stack.done;
});

function runRunnerCli(args: string[]): { status: number | null; stderr: string } {
	const result = spawnSync(
		process.execPath,
		['--import', 'tsx', 'tools/dev-runner-cli.ts', ...args],
		{
			cwd: fileURLToPath(new URL('..', import.meta.url)),
			encoding: 'utf8',
			timeout: 20_000
		}
	);
	return { status: result.status, stderr: result.stderr };
}

test('the runner CLI exits nonzero with usage when the instance flag is missing', () => {
	const { status, stderr } = runRunnerCli([]);

	assert.equal(status, 2);
	assert.match(stderr, /instance is required.*--dev or --prod/);
	assert.match(stderr, /Usage: pnpm full-stack --dev\|--prod \[--with-ssh-tunnel\]/);
});

test('the runner CLI rejects doubled and conflicting instance flags', () => {
	for (const args of [['--dev', '--dev'], ['--dev', '--prod']]) {
		const { status, stderr } = runRunnerCli(args);
		assert.equal(status, 2);
		assert.match(stderr, /exactly one of --dev or --prod/);
		assert.match(stderr, /Usage: pnpm full-stack/);
	}
});
