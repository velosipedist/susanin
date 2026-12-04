import { parseRunnerArgs, startDevStack, type DevStack, type RunnerArgs } from './dev-runner';
import { errorMessage } from './errors';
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
	fail(`${errorMessage(error)}\n\n${USAGE}`);
}

let stack: DevStack;
try {
	stack = options.withSshTunnel
		? startTunneledStack({ tunnel: loadTunnelConfig() })
		: startDevStack();
} catch (error) {
	fail(errorMessage(error));
}

process.exit(await stack.done);
