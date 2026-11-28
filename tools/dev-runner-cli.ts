import { parseRunnerArgs, startDevStack, type RunnerArgs } from './dev-runner';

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

if (options.withSshTunnel) {
	fail(
		'--with-ssh-tunnel is not available yet. Run pnpm full-stack:dev without it, or set up the tunnel by hand (see README.md).'
	);
}

const stack = startDevStack();
process.exit(await stack.done);
