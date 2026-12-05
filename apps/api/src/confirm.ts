import { createInterface } from 'node:readline';

/**
 * Prints a destruction summary and requires the operator to type `prod`.
 * Any other answer, or EOF on stdin, returns false: the caller must leave the
 * database completely untouched and exit nonzero. Shared by every destructive
 * prod command: import --reset-progress, db:reset, db:init --wipe and
 * tour:persist.
 */
export async function confirmTypedProd(summary: string): Promise<boolean> {
	const answer = await askOneLine(`${summary}\nType "prod" to proceed: `);
	return answer !== null && answer.trim() === 'prod';
}

/**
 * Asks a [y/N] question on stdout and reads one line from stdin. Only an
 * explicit y/yes proceeds; any other answer, or EOF, defaults to no. The
 * caller asks only when stdin is a real TTY, so piped automation never blocks
 * on a prompt. Used by Extraction's interactive overwrite branch.
 */
export async function confirmYesNo(question: string): Promise<boolean> {
	const answer = await askOneLine(`${question} `);
	return answer !== null && /^(y|yes)$/i.test(answer.trim());
}

/** Writes the prompt and reads one line from stdin; EOF resolves to null. */
async function askOneLine(prompt: string): Promise<string | null> {
	process.stdout.write(prompt);

	return new Promise<string | null>((resolve) => {
		const rl = createInterface({ input: process.stdin, terminal: false });
		// Resolve before closing: rl.close() emits 'close' synchronously, which
		// would otherwise win the race and turn a real answer into an abort.
		rl.once('line', (line) => {
			resolve(line);
			rl.close();
		});
		rl.once('close', () => resolve(null));
	});
}
