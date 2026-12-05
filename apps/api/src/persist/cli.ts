import { existsSync } from 'node:fs';
import { loadRequiredContentFile, parseContentCliArgs } from '../content-cli';
import { openDatabase } from '../db';
import { databaseFileFor, INSTANCE_USAGE } from '../instance';
import {
	formatPersistReport,
	persistContent,
	PersistGroupsMissingError
} from './persist';

const USAGE = `Usage: pnpm tour:persist --dev|--prod --file <yaml>

${INSTANCE_USAGE}

Options:
  --file <yaml>     Content file to install; required, with no default
  --help            Show this message

Replaces the Tour's content with the file in one transaction: resets every
Field State, deletes Sections the file does not name with their Topics,
assignments and verdicts, upserts the file's Sections, and replaces their
Topics, Fields and Sides. An absent group key preserves the stored assignment,
an explicit group: null clears it and a present Group replaces it. Accounts,
Group memberships and invite attempts are kept. Groups A–E must already exist.
The command is deterministic: it calls no model and needs no network. Dev never
prompts. Real content stays in gitignored _local/; the YAML shape is specified
in docs/content-format.md.`;

async function main(argv: string[]): Promise<void> {
	const options = parseContentCliArgs(argv, USAGE, [], { requireFile: true });
	if (!options) return;

	const content = loadRequiredContentFile(options.filePath);
	if (!content) return;

	const file = databaseFileFor(options.instance, process.env);
	if (!existsSync(file)) {
		console.error(
			`The ${options.instance} database is not initialized. Run pnpm db:init --${options.instance} first.`
		);
		process.exitCode = 1;
		return;
	}

	const { db, close } = openDatabase(file);
	try {
		const report = persistContent({ db, content });
		console.log(formatPersistReport(report));
	} catch (error) {
		if (error instanceof PersistGroupsMissingError) {
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	} finally {
		close();
	}
}

void main(process.argv.slice(2));
