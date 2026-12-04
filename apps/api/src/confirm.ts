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
