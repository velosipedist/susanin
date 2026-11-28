import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
	DEFAULT_PROCESSES,
	parseRunnerArgs,
	startDevStack,
	type ChildProcessHandle,
	type SpawnFunction
} from './dev-runner';

let nextPid = 0;

class FakeChild extends EventEmitter implements ChildProcessHandle {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly pid = 1000 + nextPid++;

	kill(): boolean {
		return true;
	}
}

type Spawned = {
	child: FakeChild;
	command: string;
	args: readonly string[];
};

function fakeSpawn(): { spawn: SpawnFunction; spawned: Spawned[] } {
	const spawned: Spawned[] = [];
	const spawn: SpawnFunction = (command, args) => {
		const child = new FakeChild();
		spawned.push({ child, command, args });
		return child;
	};
	return { spawn, spawned };
}

function fakeSignals(): EventEmitter {
	return new EventEmitter();
}

function captureOutput(): { output: PassThrough; text: () => string } {
	const output = new PassThrough();
	let text = '';
	output.on('data', (chunk) => {
		text += chunk.toString();
	});
	return { output, text: () => text };
}

function tick(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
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
		env: { WEBAPP_URL: 'https://localhost.konev.hk/learn/', DEV_AUTH: 'false' },
		kill: (child, signal) => (child as FakeChild).emit('exit', 0, signal)
	});

	assert.equal(envs.length, 4);
	assert.ok(envs.every((env) => env.WEBAPP_URL === 'https://localhost.konev.hk/learn/'));
	assert.ok(envs.every((env) => env.DEV_AUTH === 'false'));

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

test('the tunnel flag stays off unless asked for', () => {
	assert.deepEqual(parseRunnerArgs([]), { withSshTunnel: false });
	assert.deepEqual(parseRunnerArgs(['--with-ssh-tunnel']), { withSshTunnel: true });
});

test('an unknown option is rejected', () => {
	assert.throws(() => parseRunnerArgs(['--nope']), /Unknown option: --nope/);
});
