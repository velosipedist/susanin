import { spawn } from 'node:child_process';
import {
	killProcessTree,
	prefixLines,
	startDevStack,
	type ChildProcessHandle,
	type DevStack,
	type SpawnFunction
} from './dev-runner';
import {
	sshForwardArgs,
	tunnelEnv,
	verifyTunnel,
	waitForPort,
	type TunnelConfig
} from './ssh-tunnel';

export type TunneledStackOptions = {
	tunnel: TunnelConfig;
	/** Tests inject a fake stack; the CLI uses the real dev runner. */
	startStack?: (env: NodeJS.ProcessEnv) => DevStack;
	spawn?: SpawnFunction;
	kill?: (child: ChildProcessHandle, signal: NodeJS.Signals) => void;
	killTimeoutMs?: number;
	output?: NodeJS.WritableStream;
	stderr?: NodeJS.WritableStream;
	waitForLearner?: (port: number) => Promise<void>;
	verify?: (config: TunnelConfig) => Promise<void>;
};

const realSpawn: SpawnFunction = (command, args, options) => spawn(command, args, options);

/**
 * Run the dev stack behind an SSH reverse tunnel. The forward starts only after
 * the learner port listens, and either side stopping tears the other down.
 */
export function startTunneledStack(options: TunneledStackOptions): DevStack {
	const config = options.tunnel;
	const startStack = options.startStack ?? ((env: NodeJS.ProcessEnv) => startDevStack({ env }));
	const stack = startStack(tunnelEnv(config));
	const spawnChild = options.spawn ?? realSpawn;
	const output = options.output ?? process.stdout;
	const stderr = options.stderr ?? options.output ?? process.stderr;
	const kill = options.kill ?? killProcessTree;
	const killTimeoutMs = options.killTimeoutMs ?? 5_000;
	const waitForLearner = options.waitForLearner ?? ((port: number) => waitForPort(port));
	const verify = options.verify ?? ((target: TunnelConfig) => verifyTunnel(target));

	let settle!: (code: number) => void;
	const done = new Promise<number>((resolve) => {
		settle = resolve;
	});
	let finished = false;
	let tunnel: ChildProcessHandle | undefined;
	let tunnelExited = false;
	let stopRequested = false;
	let killTimer: NodeJS.Timeout | undefined;
	let stackCode: number | undefined;
	let requestedCode: number | undefined;

	function complete(): void {
		if (finished || stackCode === undefined) {
			return;
		}
		if (tunnel && !tunnelExited) {
			return;
		}
		finished = true;
		if (killTimer) {
			clearTimeout(killTimer);
		}
		settle(requestedCode ?? stackCode);
	}

	function signalTunnel(signal: NodeJS.Signals): void {
		if (!tunnel) {
			return;
		}
		try {
			kill(tunnel, signal);
		} catch {
			tunnel.kill(signal);
		}
	}

	function stopTunnel(): void {
		if (!tunnel || tunnelExited || stopRequested) {
			return;
		}
		stopRequested = true;
		killTimer = setTimeout(() => {
			if (!tunnelExited) {
				signalTunnel('SIGKILL');
			}
		}, killTimeoutMs);
		signalTunnel('SIGTERM');
	}

	function requestExit(code: number): void {
		if (requestedCode === undefined) {
			requestedCode = code;
		}
		stopTunnel();
		if (stackCode === undefined) {
			void stack.stop();
		}
		complete();
	}

	function handleTunnelExit(code: number | null, signal: NodeJS.Signals | null): void {
		tunnelExited = true;
		if (killTimer) {
			clearTimeout(killTimer);
		}
		if (finished) {
			return;
		}
		if (!stopRequested) {
			const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
			stderr.write(`[tunnel] SSH exited with ${reason}; stopping the stack\n`);
			requestExit(code !== null && code > 0 ? code : 1);
			return;
		}
		complete();
	}

	function startTunnel(): boolean {
		let child: ChildProcessHandle;
		try {
			child = spawnChild('ssh', sshForwardArgs(config), {
				detached: process.platform !== 'win32',
				stdio: ['ignore', 'pipe', 'pipe'],
				env: { ...process.env }
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			stderr.write(`[tunnel] could not start SSH: ${message}\n`);
			requestExit(1);
			return false;
		}

		tunnel = child;
		if (child.stdout) {
			prefixLines(child.stdout, output, '[tunnel]');
		}
		if (child.stderr) {
			prefixLines(child.stderr, stderr, '[tunnel]');
		}
		child.on('exit', handleTunnelExit);
		child.on('error', (error) => {
			if (tunnelExited || finished) {
				return;
			}
			tunnelExited = true;
			if (killTimer) {
				clearTimeout(killTimer);
			}
			stderr.write(`[tunnel] could not start SSH: ${error.message}\n`);
			requestExit(1);
		});
		return true;
	}

	async function connect(): Promise<void> {
		let readiness: 'ready' | 'stopped';
		try {
			readiness = await Promise.race([
				waitForLearner(config.learnPort).then(() => 'ready' as const),
				stack.done.then(() => 'stopped' as const)
			]);
		} catch (error) {
			if (finished) {
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			stderr.write(`[tunnel] ${message}\n`);
			requestExit(1);
			return;
		}

		if (readiness === 'stopped' || finished) {
			return;
		}

		if (!startTunnel()) {
			return;
		}

		if (tunnelExited || requestedCode !== undefined) {
			return;
		}

		try {
			await verify(config);
		} catch (error) {
			if (finished) {
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			stderr.write(`[tunnel] startup check failed: ${message}\n`);
			requestExit(1);
		}
	}

	void stack.done.then((code) => {
		stackCode = code;
		stopTunnel();
		complete();
	});
	void connect();

	return {
		done,
		stop: () => {
			requestExit(130);
			return done;
		}
	};
}
