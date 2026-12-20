import { createInterface, type Interface } from 'node:readline';

const PROD_PROMPT = 'Type "prod" to proceed: ';

/**
 * Prints a destruction summary and requires the operator to type `prod`.
 * Any other answer, or EOF on stdin, returns false: the caller must leave the
 * database completely untouched and exit nonzero. Shared by the destructive
 * prod commands: db:init --wipe, tour:persist and unflagged quiz:persist.
 */
export async function confirmTypedProd(summary: string): Promise<boolean> {
	const input = createLineConfirmation();
	try {
		const answer = await input.ask(`${summary}\n${PROD_PROMPT}`);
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
	const prodSummary = input.prodSummary;
	if (prodSummary !== undefined) {
		process.stdout.write(`${prodSummary}\n`);
	}
	process.stdout.write(
		`WARNING: "${input.name}" (${input.code}) is an Admin-touched Quiz.\n` +
			'The database is authoritative for it until a confirmed persist overwrites it.\n'
	);

	if (!process.stdin.isTTY) {
		process.stdout.write('This confirmation requires an interactive terminal.\n');
		return false;
	}

	const codePrompt = `Type the exact Quiz Code "${input.code}" to overwrite this Admin-touched Quiz: `;
	const lines = createLineConfirmation();
	try {
		if (prodSummary === undefined) {
			return matchesTypedExactly(await lines.ask(codePrompt), input.code);
		}

		const first = await lines.ask(PROD_PROMPT);
		if (matchesTyped(first, 'prod')) {
			return matchesTypedExactly(await lines.ask(codePrompt), input.code);
		}
		if (matchesTypedExactly(first, input.code)) {
			return matchesTyped(await lines.ask(PROD_PROMPT), 'prod');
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
		// A line clears `waiting` before any following 'close' fires, so a real
		// answer is never mistaken for EOF when stdin ends right after it.
		reader.on('line', (line) => {
			if (!waiting) {
				buffered.push(line);
				return;
			}
			const resolve = waiting;
			waiting = null;
			resolve(line);
		});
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
			const bufferedLine = buffered.shift();
			if (bufferedLine !== undefined) return Promise.resolve(bufferedLine);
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
