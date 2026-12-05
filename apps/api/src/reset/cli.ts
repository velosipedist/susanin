import { confirmTypedProd } from '../confirm';
import { FILE_OPTION_USAGE, loadContentFile, parseContentCliArgs } from '../content-cli';
import { formatContentReport } from '../content-report';
import { openDatabase, withExistingDatabase } from '../db';
import { importContent } from '../import/import-content';
import { databaseFileFor, INSTANCE_USAGE } from '../instance';
import { destructionCounts, formatDestructionSummary, wipeToGroups } from './reset';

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
	const options = parseContentCliArgs(argv, USAGE);
	if (!options) return;

	const file = databaseFileFor(options.instance, process.env);

	if (options.instance === 'prod') {
		const confirmed = await confirmTypedProd(
			formatDestructionSummary(withExistingDatabase(file, destructionCounts))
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
		if (loaded.status !== 'loaded') return;

		const report = importContent({ db, content: loaded.content, resetProgress: false });
		console.log(formatContentReport(report, 'Imported'));
	} finally {
		close();
	}
}

void main(process.argv.slice(2));
