import { createInterface } from 'node:readline';

/**
 * Prints a destruction summary and requires the operator to type `prod`.
 * Any other answer, or EOF on stdin, returns false: the caller must leave the
 * database completely untouched and exit nonzero. Shared by every prod wipe
 * (import --reset-progress, and db:reset).
 */
export async function confirmTypedProd(summary: string): Promise<boolean> {
	process.stdout.write(`${summary}\nType "prod" to proceed: `);

	const answer = await new Promise<string | null>((resolve) => {
		const rl = createInterface({ input: process.stdin, terminal: false });
		// Resolve before closing: rl.close() emits 'close' synchronously, which
		// would otherwise win the race and turn a real answer into an abort.
		rl.once('line', (line) => {
			resolve(line);
			rl.close();
		});
		rl.once('close', () => resolve(null));
	});

	return answer !== null && answer.trim() === 'prod';
}

/**
 * Asks a [y/N] question on stdout and reads one line from stdin. Only an
 * explicit y/yes proceeds; any other answer, or EOF, defaults to no. The
 * caller asks only when stdin is a real TTY, so piped automation never blocks
 * on a prompt. Used by Extraction's interactive overwrite branch.
 */
export async function confirmYesNo(question: string): Promise<boolean> {
	process.stdout.write(`${question} `);

	const answer = await new Promise<string | null>((resolve) => {
		const rl = createInterface({ input: process.stdin, terminal: false });
		// Resolve before closing, exactly as confirmTypedProd does: rl.close()
		// emits 'close' synchronously and would otherwise swallow a real answer.
		rl.once('line', (line) => {
			resolve(line);
			rl.close();
		});
		rl.once('close', () => resolve(null));
	});

	return answer !== null && /^(y|yes)$/i.test(answer.trim());
}
