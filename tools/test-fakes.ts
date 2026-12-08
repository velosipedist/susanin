import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessHandle, SpawnFunction } from './dev-runner';

let nextPid = 0;

/** A stand-in child process that tests drive by emitting `exit` and `error`. */
export class FakeChild extends EventEmitter implements ChildProcessHandle {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly pid = 1000 + nextPid++;

	kill(): boolean {
		return true;
	}
}

export type Spawned = {
	child: FakeChild;
	command: string;
	args: readonly string[];
	env: NodeJS.ProcessEnv;
};

/** Records every spawned child so a test can inspect and drive it. */
export function fakeSpawn(): { spawn: SpawnFunction; spawned: Spawned[] } {
	const spawned: Spawned[] = [];
	const spawn: SpawnFunction = (command, args, options) => {
		const child = new FakeChild();
		spawned.push({ child, command, args, env: options.env });
		return child;
	};
	return { spawn, spawned };
}

/** Collects everything written to a stream so a test can assert on the output. */
export function captureOutput(): { output: PassThrough; text: () => string } {
	const output = new PassThrough();
	let text = '';
	output.on('data', (chunk) => {
		text += chunk.toString();
	});
	return { output, text: () => text };
}

/** Let pending promise callbacks and stream events run. */
export function tick(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}
