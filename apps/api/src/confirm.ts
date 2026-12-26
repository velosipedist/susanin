import { createInterface, type Interface } from 'node:readline';

const PROD_PROMPT = 'Type "prod" to proceed: ';
const TERMINAL_REQUIRED = 'This confirmation requires an interactive terminal.';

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
 * Requires an interactive terminal before `confirmTypedProd`. Non-interactive
 * stdin still prints the destruction summary and the terminal requirement, then
 * returns false so the caller writes nothing.
 */
export async function confirmTypedProdInTerminal(summary: string): Promise<boolean> {
	if (!process.stdin.isTTY) {
		console.log(summary);
		console.log(TERMINAL_REQUIRED);
		return false;
	}
	return confirmTypedProd(summary);
}

/**
 * Requires an interactive terminal to overwrite an Admin-touched Quiz. Dev asks
 * only for the exact Quiz Code; prod also asks for `prod`, in either order.
 * A wrong value, EOF or non-interactive stdin returns false so the caller writes
 * nothing.
 */
export function confirmAdminTouchedQuiz(input: {
	name: string;
	code: string;
	prodSummary?: string;
}): Promise<boolean> {
	return confirmAdminTouched({
		kind: 'Quiz',
		name: input.name,
		identifier: input.code,
		identifierLabel: 'Quiz Code',
		prodSummary: input.prodSummary
	});
}

/**
 * Requires an interactive terminal to overwrite an Admin-touched Tour. Dev asks
 * only for the exact Tour Alias; prod also asks for `prod`, in either order.
 * A wrong value, EOF or non-interactive stdin returns false so the caller writes
 * nothing.
 */
export function confirmAdminTouchedTour(input: {
	name: string;
	alias: string;
	prodSummary?: string;
}): Promise<boolean> {
	return confirmAdminTouched({
		kind: 'Tour',
		name: input.name,
		identifier: input.alias,
		identifierLabel: 'Tour Alias',
		prodSummary: input.prodSummary
	});
}

async function confirmAdminTouched(input: {
	kind: 'Quiz' | 'Tour';
	name: string;
	identifier: string;
	identifierLabel: string;
	prodSummary?: string;
}): Promise<boolean> {
	const { kind, name, identifier, identifierLabel, prodSummary } = input;
	if (prodSummary !== undefined) {
		process.stdout.write(`${prodSummary}\n`);
	}
	process.stdout.write(
		`WARNING: "${name}" (${identifier}) is an Admin-touched ${kind}.\n` +
			'The database is authoritative for it until a confirmed persist overwrites it.\n'
	);

	if (!process.stdin.isTTY) {
		process.stdout.write(`${TERMINAL_REQUIRED}\n`);
		return false;
	}

	const identifierPrompt = `Type the exact ${identifierLabel} "${identifier}" to overwrite this Admin-touched ${kind}: `;
	const lines = createLineConfirmation();
	try {
		if (prodSummary === undefined) {
			return matchesTypedExactly(await lines.ask(identifierPrompt), identifier);
		}

		const first = await lines.ask(PROD_PROMPT);
		if (matchesTyped(first, 'prod')) {
			return matchesTypedExactly(await lines.ask(identifierPrompt), identifier);
		}
		if (matchesTypedExactly(first, identifier)) {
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
