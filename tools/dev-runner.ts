import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** One long-running process that makes up the development stack. */
export type DevProcess = {
	name: string;
	command: string;
	args: readonly string[];
};

export type ChildProcessHandle = {
	readonly pid?: number;
	readonly stdout: NodeJS.ReadableStream | null;
	readonly stderr: NodeJS.ReadableStream | null;
	on(
		event: 'exit',
		listener: (code: number | null, signal: NodeJS.Signals | null) => void
	): unknown;
	on(event: 'error', listener: (error: Error) => void): unknown;
	kill(signal?: NodeJS.Signals): boolean;
};

export type SpawnFunction = (
	command: string,
	args: readonly string[],
	options: { detached: boolean; stdio: ['ignore', 'pipe', 'pipe'] }
) => ChildProcessHandle;

export type SignalSource = {
	on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
	off(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
};

export type DevStackOptions = {
	processes?: readonly DevProcess[];
	spawn?: SpawnFunction;
	output?: NodeJS.WritableStream;
	stderr?: NodeJS.WritableStream;
	signals?: SignalSource;
	kill?: (child: ChildProcessHandle, signal: NodeJS.Signals) => void;
	killTimeoutMs?: number;
};

export type DevStack = {
	done: Promise<number>;
	stop: () => Promise<number>;
};

export type RunnerArgs = {
	withSshTunnel: boolean;
};

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

export const DEFAULT_PROCESSES: readonly DevProcess[] = [
	{ name: 'api', command: pnpm, args: ['--filter', '@susanin/api', 'dev'] },
	{ name: 'learn', command: pnpm, args: ['--filter', '@susanin/learn', 'dev'] },
	{ name: 'admin', command: pnpm, args: ['--filter', '@susanin/admin', 'dev'] },
	{ name: 'bot', command: pnpm, args: ['--filter', '@susanin/bot', 'dev'] }
];

const realSpawn: SpawnFunction = (command, args, options) => spawn(command, args, options);

export function parseRunnerArgs(argv: readonly string[]): RunnerArgs {
	const unknown = argv.filter((arg) => arg !== '--with-ssh-tunnel');
	if (unknown.length > 0) {
		throw new Error(`Unknown option: ${unknown.join(', ')}`);
	}
	return { withSshTunnel: argv.includes('--with-ssh-tunnel') };
}

/** Copy a child stream to the terminal, one prefixed line at a time. */
export function prefixLines(
	input: NodeJS.ReadableStream,
	output: NodeJS.WritableStream,
	prefix: string
): void {
	const lines = createInterface({ input, crlfDelay: Infinity });
	lines.on('line', (line) => {
		output.write(`${prefix} ${line}\n`);
	});
}

/**
 * Start the four dev servers as one command. The first child to exit stops the
 * rest; Ctrl-C does the same with the shell's usual 130 status.
 */
export function startDevStack(options: DevStackOptions = {}): DevStack {
	const specs = options.processes ?? DEFAULT_PROCESSES;
	const spawnChild = options.spawn ?? realSpawn;
	const output = options.output ?? process.stdout;
	const stderr = options.stderr ?? options.output ?? process.stderr;
	const signals = options.signals ?? (process as unknown as SignalSource);
	const kill = options.kill ?? killProcessTree;
	const killTimeoutMs = options.killTimeoutMs ?? 5_000;

	type Running = { spec: DevProcess; child: ChildProcessHandle; exited: boolean };
	const running: Running[] = [];

	let settle!: (code: number) => void;
	const done = new Promise<number>((resolve) => {
		settle = resolve;
	});
	let finished = false;
	let stopping = false;
	let exitCode = 1;
	let forceTimer: NodeJS.Timeout | undefined;

	const onSigint = () => requestStop(130);
	const onSigterm = () => requestStop(143);
	signals.on('SIGINT', onSigint);
	signals.on('SIGTERM', onSigterm);

	function complete(code: number): void {
		if (finished) {
			return;
		}
		finished = true;
		if (forceTimer) {
			clearTimeout(forceTimer);
		}
		signals.off('SIGINT', onSigint);
		signals.off('SIGTERM', onSigterm);
		settle(code);
	}

	function allExited(): boolean {
		return running.every((entry) => entry.exited);
	}

	function requestStop(code: number): void {
		if (finished) {
			return;
		}
		if (!stopping) {
			stopping = true;
			exitCode = code;
			forceTimer = setTimeout(() => {
				for (const entry of running) {
					if (!entry.exited) {
						try {
							kill(entry.child, 'SIGKILL');
						} catch {
							entry.child.kill('SIGKILL');
						}
					}
				}
			}, killTimeoutMs);
			for (const entry of running) {
				if (entry.exited) {
					continue;
				}
				try {
					kill(entry.child, 'SIGTERM');
				} catch {
					entry.child.kill('SIGTERM');
				}
			}
		}
		if (allExited()) {
			complete(exitCode);
		}
	}

	function handleExit(
		entry: Running,
		code: number | null,
		signal: NodeJS.Signals | null
	): void {
		entry.exited = true;
		if (finished) {
			return;
		}
		if (stopping) {
			if (allExited()) {
				complete(exitCode);
			}
			return;
		}

		const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
		stderr.write(`[${entry.spec.name}] exited with ${reason}; stopping the stack\n`);
		requestStop(code && code !== 0 ? code : 1);
	}

	for (const spec of specs) {
		if (stopping) {
			break;
		}
		try {
			const child = spawnChild(spec.command, spec.args, {
				detached: process.platform !== 'win32',
				stdio: ['ignore', 'pipe', 'pipe']
			});
			const entry: Running = { spec, child, exited: false };
			running.push(entry);

			if (child.stdout) {
				prefixLines(child.stdout, output, `[${spec.name}]`);
			}
			if (child.stderr) {
				prefixLines(child.stderr, stderr, `[${spec.name}]`);
			}
			child.on('exit', (code, signal) => handleExit(entry, code, signal));
			child.on('error', (error) => {
				if (entry.exited) {
					return;
				}
				entry.exited = true;
				stderr.write(`[${spec.name}] could not start: ${error.message}\n`);
				if (stopping) {
					if (allExited()) {
						complete(exitCode);
					}
					return;
				}
				requestStop(1);
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			stderr.write(`[${spec.name}] could not start: ${message}\n`);
			requestStop(1);
		}
	}

	if (running.length === 0 || (stopping && allExited())) {
		complete(exitCode);
	}

	return {
		done,
		stop: () => {
			requestStop(130);
			return done;
		}
	};
}

function killProcessTree(child: ChildProcessHandle, signal: NodeJS.Signals): void {
	if (process.platform !== 'win32' && child.pid !== undefined) {
		try {
			process.kill(-child.pid, signal);
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
				throw error;
			}
		}
	}
	child.kill(signal);
}
