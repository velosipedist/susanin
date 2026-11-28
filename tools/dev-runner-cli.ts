import { parseRunnerArgs, startDevStack } from './dev-runner';

let options: ReturnType<typeof parseRunnerArgs>;
try {
	options = parseRunnerArgs(process.argv.slice(2));
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`${message}\n\nUsage: pnpm full-stack:dev [--with-ssh-tunnel]`);
	process.exit(2);
}

if (options.withSshTunnel) {
	console.error(
		'--with-ssh-tunnel is not available yet. Run pnpm full-stack:dev without it, or set up the tunnel by hand (see README.md).'
	);
	process.exit(2);
}

const stack = startDevStack();
const code = await stack.done;
process.exit(code);
