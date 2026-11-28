import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { ChildProcessHandle, DevStack, SpawnFunction } from './dev-runner';
import { startTunneledStack, type TunneledStackOptions } from './tunneled-stack';

const tunnel = {
	learnPort: 6001,
	remotePort: 5180,
	publicUrl: new URL('https://localhost.konev.hk/learn/'),
	sshHost: 'prod-root'
};

let nextPid = 0;

class FakeChild extends EventEmitter implements ChildProcessHandle {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly pid = 2000 + nextPid++;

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

function deferred<T>(): {
	promise: Promise<T>;
	resolve: (value: T) => void;
} {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

function flush(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function captureOutput(): { output: PassThrough; text: () => string } {
	const output = new PassThrough();
	let text = '';
	output.on('data', (chunk) => {
		text += chunk.toString();
	});
	return { output, text: () => text };
}

function fakeStack(): {
	startStack: (env: NodeJS.ProcessEnv) => DevStack;
	envs: NodeJS.ProcessEnv[];
	stops: () => number;
	exit: (code: number) => void;
} {
	const done = deferred<number>();
	const envs: NodeJS.ProcessEnv[] = [];
	let stops = 0;

	return {
		startStack: (env) => {
			envs.push(env);
			return {
				done: done.promise,
				stop: async () => {
					stops += 1;
					done.resolve(130);
					return 130;
				}
			};
		},
		envs,
		stops: () => stops,
		exit: (code) => done.resolve(code)
	};
}

function baseOptions(overrides: Partial<TunneledStackOptions> = {}): TunneledStackOptions {
	return {
		tunnel,
		startStack: () => ({ done: Promise.resolve(0), stop: async () => 0 }),
		spawn: fakeSpawn().spawn,
		kill: (child, signal) => (child as FakeChild).emit('exit', 0, signal),
		waitForLearner: async () => {},
		verify: async () => {},
		...overrides
	};
}

test('waits for the learner port before starting SSH', async () => {
	const ready = deferred<void>();
	const { spawn, spawned } = fakeSpawn();
	const stack = fakeStack();
	const handle = startTunneledStack(
		baseOptions({
			startStack: stack.startStack,
			spawn,
			waitForLearner: () => ready.promise
		})
	);

	assert.equal(spawned.length, 0);

	ready.resolve();
	await flush();

	assert.equal(spawned.length, 1);
	assert.equal(spawned[0].command, 'ssh');

	stack.exit(130);
	assert.equal(await handle.done, 130);
});

test('overrides the bot URL and turns DEV_AUTH off for the tunnel run', async () => {
	const stack = fakeStack();
	const { spawn, spawned } = fakeSpawn();
	const options = baseOptions({ startStack: stack.startStack, spawn });

	startTunneledStack(options);
	await flush();

	assert.equal(stack.envs[0].WEBAPP_URL, 'https://localhost.konev.hk/learn/');
	assert.equal(stack.envs[0].DEV_AUTH, 'false');
	assert.equal(stack.envs[0].LEARN_PORT, '6001');

	stack.exit(130);
	await flush();
	assert.equal(spawned.length, 1);
});

test('SSH forwards the learner port with failure-safe options', async () => {
	const stack = fakeStack();
	const { spawn, spawned } = fakeSpawn();
	const handle = startTunneledStack(baseOptions({ startStack: stack.startStack, spawn }));

	await flush();

	const args = spawned[0].args;
	assert.ok(args.includes('ExitOnForwardFailure=yes'));
	assert.ok(args.includes('ServerAliveInterval=15'));
	assert.equal(args[args.indexOf('-R') + 1], '127.0.0.1:5180:127.0.0.1:6001');

	stack.exit(130);
	await handle.done;
});

test('SSH exit stops the stack and exits nonzero', async () => {
	const stack = fakeStack();
	const { spawn, spawned } = fakeSpawn();
	const killed: string[] = [];
	const handle = startTunneledStack(
		baseOptions({
			startStack: stack.startStack,
			spawn,
			kill: (child, signal) => {
				killed.push(signal);
				(child as FakeChild).emit('exit', 0, signal);
			}
		})
	);

	await flush();
	spawned[0].child.emit('exit', 7, null);

	assert.equal(await handle.done, 7);
	assert.equal(stack.stops(), 1);
	assert.deepEqual(killed, []);
});

test('an unexpected clean SSH exit still fails the command', async () => {
	const stack = fakeStack();
	const { spawn, spawned } = fakeSpawn();
	const handle = startTunneledStack(baseOptions({ startStack: stack.startStack, spawn }));

	await flush();
	spawned[0].child.emit('exit', 0, null);

	assert.equal(await handle.done, 1);
	assert.equal(stack.stops(), 1);
});

test('SSH exit waits for the stack to stop before the command exits', async () => {
	const { spawn, spawned } = fakeSpawn();
	const stackDone = deferred<number>();
	let stopped = false;
	const handle = startTunneledStack(
		baseOptions({
			startStack: () => ({
				done: stackDone.promise,
				stop: async () => {
					stopped = true;
					return 130;
				}
			}),
			spawn
		})
	);

	await flush();
	spawned[0].child.emit('exit', 7, null);
	await flush();

	assert.equal(stopped, true);
	let settled = false;
	void handle.done.then(() => {
		settled = true;
	});
	await flush();
	assert.equal(settled, false);

	stackDone.resolve(130);
	assert.equal(await handle.done, 7);
});

test('stack exit stops SSH', async () => {
	const stack = fakeStack();
	const { spawn, spawned } = fakeSpawn();
	const killed: string[] = [];
	const handle = startTunneledStack(
		baseOptions({
			startStack: stack.startStack,
			spawn,
			kill: (child, signal) => {
				killed.push(signal);
				(child as FakeChild).emit('exit', 0, signal);
			}
		})
	);

	await flush();
	stack.exit(3);

	assert.equal(await handle.done, 3);
	assert.deepEqual(killed, ['SIGTERM']);
	assert.equal(spawned.length, 1);
});

test('Ctrl-C stops the stack and the SSH forward', async () => {
	const stack = fakeStack();
	const { spawn } = fakeSpawn();
	const killed: string[] = [];
	const handle = startTunneledStack(
		baseOptions({
			startStack: stack.startStack,
			spawn,
			kill: (child, signal) => {
				killed.push(signal);
				(child as FakeChild).emit('exit', 0, signal);
			}
		})
	);

	await flush();
	stack.exit(130);

	assert.equal(await handle.done, 130);
	assert.deepEqual(killed, ['SIGTERM']);
});

test('startup check failure stops both processes and names the cause', async () => {
	const stack = fakeStack();
	const { spawn } = fakeSpawn();
	const killed: string[] = [];
	const { output, text } = captureOutput();
	const handle = startTunneledStack(
		baseOptions({
			startStack: stack.startStack,
			spawn,
			kill: (child, signal) => {
				killed.push(signal);
				(child as FakeChild).emit('exit', 0, signal);
			},
			verify: async () => {
				throw new Error(
					'POST https://localhost.konev.hk/api/dev/session returned 200, so DEV_AUTH is on.'
				);
			},
			stderr: output
		})
	);

	assert.equal(await handle.done, 1);
	assert.equal(stack.stops(), 1);
	assert.deepEqual(killed, ['SIGTERM']);
	assert.match(text(), /DEV_AUTH/);
});

test('SSH failing to start stops the stack with a clear error', async () => {
	const stack = fakeStack();
	const { spawn, spawned } = fakeSpawn();
	const { output, text } = captureOutput();
	const handle = startTunneledStack(
		baseOptions({ startStack: stack.startStack, spawn, stderr: output })
	);

	await flush();
	spawned[0].child.emit('error', new Error('ssh: command not found'));

	assert.equal(await handle.done, 1);
	assert.equal(stack.stops(), 1);
	assert.match(text(), /ssh: command not found/);
});
