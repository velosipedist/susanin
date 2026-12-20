import { createInterface, type Interface } from 'node:readline';

/**
 * Prints a destruction summary and requires the operator to type `prod`.
 * Any other answer, or EOF on stdin, returns false: the caller must leave the
 * database completely untouched and exit nonzero. Shared by the destructive
 * prod commands: db:init --wipe, tour:persist and unflagged quiz:persist.
 */
export async function confirmTypedProd(summary: string): Promise<boolean> {
	const input = createLineConfirmation();
	try {
		const answer = await input.ask(`${summary}\nType "prod" to proceed: `);
		return matchesTyped(answer, 'prod');
	} finally {
		input.close();
	}
}

/**
 * Requires an interactive terminal to overwrite an Admin-touched Quiz. Dev asks
 * only for the exact Quiz Code; prod also asks for `prod`, in either order.
 * A wrong value, EOF or non-interactive stdin returns false so the caller writes
 * nothing.
 */
export async function confirmAdminTouchedQuiz(input: {
	name: string;
	code: string;
	prodSummary?: string;
}): Promise<boolean> {
	if (input.prodSummary) {
		process.stdout.write(`${input.prodSummary}\n`);
	}
	process.stdout.write(
		`WARNING: "${input.name}" (${input.code}) is an Admin-touched Quiz.\n` +
			'The database is authoritative for it until a confirmed persist overwrites it.\n'
	);

	if (!process.stdin.isTTY) {
		process.stdout.write('This confirmation requires an interactive terminal.\n');
		return false;
	}

	const lines = createLineConfirmation();
	try {
		if (!input.prodSummary) {
			const answer = await lines.ask(
				`Type the exact Quiz Code "${input.code}" to overwrite this Admin-touched Quiz: `
			);
			return matchesTypedExactly(answer, input.code);
		}

		const first = await lines.ask('Type "prod" to proceed: ');
		if (matchesTyped(first, 'prod')) {
			const code = await lines.ask(
				`Type the exact Quiz Code "${input.code}" to overwrite this Admin-touched Quiz: `
			);
			return matchesTypedExactly(code, input.code);
		}
		if (matchesTypedExactly(first, input.code)) {
			const prod = await lines.ask('Type "prod" to proceed: ');
			return matchesTyped(prod, 'prod');
		}
		return false;
	} finally {
		lines.close();
	}
}

function matchesTyped(answer: string | null, expected: string): boolean {
	return answer !== null && answer.trim() === expected;
}

function matchesTypedExactly(answer: string | null, expected: string): boolean {
	return answer === expected;
}

type LineConfirmation = {
	ask(prompt: string): Promise<string | null>;
	close(): void;
};

/**
 * Reads one line at a time from stdin for a sequence of prompts. Lines that
 * arrive before the next prompt are buffered instead of lost, so a multi-line
 * answer works under a pseudo-terminal or a pipe alike.
 */
function createLineConfirmation(): LineConfirmation {
	let reader: Interface | null = null;
	let ended = false;
	const buffered: string[] = [];
	let waiting: ((line: string | null) => void) | null = null;

	function start(): void {
		if (reader || ended) return;
		reader = createInterface({ input: process.stdin, terminal: false });
		reader.on('line', (line) => {
			if (waiting) {
				const resolve = waiting;
				waiting = null;
				resolve(line);
			} else {
				buffered.push(line);
			}
		});
		// Resolve before closing: closing emits 'close' synchronously, which
		// would otherwise win the race and turn a real answer into an abort.
		reader.on('close', () => {
			ended = true;
			reader = null;
			if (waiting) {
				const resolve = waiting;
				waiting = null;
				resolve(null);
			}
		});
	}

	return {
		ask(prompt) {
			process.stdout.write(prompt);
			if (buffered.length > 0) return Promise.resolve(buffered.shift()!);
			if (ended) return Promise.resolve(null);
			return new Promise((resolve) => {
				waiting = resolve;
				start();
			});
		},
		close() {
			ended = true;
			if (reader) {
				const active = reader;
				reader = null;
				active.close();
			}
		}
	};
}
