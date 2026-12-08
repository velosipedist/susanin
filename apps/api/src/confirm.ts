import { createInterface } from 'node:readline';

/**
 * Prints a destruction summary and requires the operator to type `prod`.
 * Any other answer, or EOF on stdin, returns false: the caller must leave the
 * database completely untouched and exit nonzero. Shared by the destructive
 * prod commands: db:init --wipe and tour:persist.
 */
export async function confirmTypedProd(summary: string): Promise<boolean> {
	const answer = await askOneLine(`${summary}\nType "prod" to proceed: `);
	return answer !== null && answer.trim() === 'prod';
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
