import { existsSync } from 'node:fs';
import { confirmTypedProd } from '../confirm';
import {
	FILE_OPTION_USAGE,
	INSTANCE_USAGE,
	loadContentFile,
	parseContentCliArgs,
	type ContentCliOptions
} from '../content-cli';
import { openDatabase } from '../db';
import { formatImportReport, importContent } from '../import/import-content';
import { databaseFileFor } from '../instance';
import {
	destructionCounts,
	formatDestructionSummary,
	wipeToGroups,
	type DestructionCounts
} from './reset';

const USAGE = `Usage: pnpm db:reset --dev|--prod [options]

${INSTANCE_USAGE}

Options:
${FILE_OPTION_USAGE}
  --help             Show this message

Wipes every Account, Field State, Group membership, invite attempt, Section,
Topic and Field, keeps and ensures the five Groups A–E, then imports the
content file. A missing file is a warning: the Groups-only database is still
runnable. Dev never prompts; on prod, type "prod" to confirm the exact
destruction counts. The YAML shape is specified in docs/content-format.md.`;

async function main(argv: string[]): Promise<void> {
	let options: ContentCliOptions;
	try {
		options = parseContentCliArgs(argv, USAGE);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error('');
		console.error(USAGE);
		process.exitCode = 1;
		return;
	}

	const file = databaseFileFor(options.instance, process.env);

	if (options.instance === 'prod') {
		const confirmed = await confirmTypedProd(
			formatDestructionSummary(prodDestructionCounts(file))
		);
		if (!confirmed) {
			console.error('Aborted: nothing was changed.');
			process.exitCode = 1;
			return;
		}
	}

	const { db, close } = openDatabase(file);
	try {
		wipeToGroups(db);
		console.log(`Reset the ${options.instance} database to the five Groups A–E.`);

		// Content import runs unconditionally after the wipe; a missing file is
		// a warning, and the Groups-only database stays runnable.
		const loaded = loadContentFile(options.filePath);
		if (loaded.status === 'missing') return;
		if (loaded.status === 'invalid') {
			process.exitCode = 1;
			return;
		}

		const report = importContent({ db, content: loaded.content, resetProgress: false });
		console.log(formatImportReport(report));
	} finally {
		close();
	}
}

/**
 * Counts what a prod reset would destroy without creating a missing database:
 * an empty in-memory database gives the same zero counts, so an aborted first
 * boot leaves no file behind.
 */
function prodDestructionCounts(file: string): DestructionCounts {
	const { db, close } = openDatabase(existsSync(file) ? file : ':memory:');
	try {
		return destructionCounts(db);
	} finally {
		close();
	}
}

main(process.argv.slice(2));
