import { parseRunnerArgs, startDevStack, type RunnerArgs } from './dev-runner';
import { loadTunnelConfig } from './ssh-tunnel';
import { startTunneledStack } from './tunneled-stack';

const USAGE = 'Usage: pnpm full-stack:dev [--with-ssh-tunnel]';

function fail(message: string): never {
	console.error(message);
	process.exit(2);
}

let options: RunnerArgs;
try {
	options = parseRunnerArgs(process.argv.slice(2));
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	fail(`${message}\n\n${USAGE}`);
}

let stack: ReturnType<typeof startDevStack>;
try {
	stack = options.withSshTunnel
		? startTunneledStack({ tunnel: loadTunnelConfig() })
		: startDevStack();
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	fail(message);
}

process.exit(await stack.done);
