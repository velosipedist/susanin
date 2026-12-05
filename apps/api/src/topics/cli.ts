import { resolve } from 'node:path';
import { nextValue, reportUsageError } from '../content-cli';
import { deepSeekConfigFromEnv, DeepSeekError } from '../extract/deepseek';
import { ExtractionError } from '../extract/fields';
import { ContentFormatError } from '../import/content';
import { parseTopics } from './parse-topics';

const USAGE = `Usage: pnpm tour:parse:topics --brief <pdf> --sides <json> --out <yaml>

Options:
  --brief <pdf>   Brief PDF to detect Sections and Topics from
  --sides <json>  Sides cache from tour:parse:sides; every Side is re-derived from it
  --out <yaml>    Content file to create or update
  --help          Show this message

Parses the Brief into the Content file, authors every new Topic's six Fields with
DeepSeek, and takes every Side from the Sides cache (unmatched Topics stay unset
with a warning). Existing Topics under the same Section number and name keep
their Fields and group assignment and spend no model calls. The file is written
through an atomic rename after each completed Topic. No path has a default and
the command never opens a database, so it needs no --dev/--prod flag. Set
DEEPSEEK_API_KEY (and optionally DEEPSEEK_API_BASE) in the root .env.`;

type Options = {
	briefPath: string;
	sidesPath: string;
	outPath: string;
};

/** Hand-rolled flags: --brief, --sides, --out, --help; anything else is unknown. */
function parseArgs(argv: string[]): Options | null {
	if (argv.includes('--help')) {
		console.log(USAGE);
		process.exit(0);
	}

	try {
		let briefPath: string | null = null;
		let sidesPath: string | null = null;
		let outPath: string | null = null;
		for (let index = 0; index < argv.length; index += 1) {
			const argument = argv[index];
			if (argument === '--brief') {
				briefPath = nextValue(argv, ++index, '--brief');
				continue;
			}
			if (argument === '--sides') {
				sidesPath = nextValue(argv, ++index, '--sides');
				continue;
			}
			if (argument === '--out') {
				outPath = nextValue(argv, ++index, '--out');
				continue;
			}
			if (argument.startsWith('--')) throw new Error(`Unknown argument: ${argument}`);
			throw new Error(`Unexpected extra argument: ${argument}`);
		}
		if (!briefPath) throw new Error('A Brief PDF path is required.');
		if (!sidesPath) throw new Error('A Sides cache path is required.');
		if (!outPath) throw new Error('An output path is required.');
		return {
			briefPath: resolve(briefPath),
			sidesPath: resolve(sidesPath),
			outPath: resolve(outPath)
		};
	} catch (error) {
		reportUsageError(error, USAGE);
		return null;
	}
}

async function main(argv: string[]): Promise<void> {
	const options = parseArgs(argv);
	if (!options) return;

	try {
		const report = await parseTopics({
			...options,
			config: () => deepSeekConfigFromEnv(process.env),
			onProgress: (message) => console.error(message),
			onWarning: (message) => console.error(`Warning: ${message}`)
		});
		console.log(`Parsed ${report.sectionCount} sections and ${report.topicCount} topics.`);
		console.log(
			`Fields: ${report.authoredFieldCount} authored, ${report.notApplicableFieldCount} marked not applicable, ${report.unwrittenFieldCount} unwritten.`
		);
		console.log(`Content written to ${options.outPath}.`);
	} catch (error) {
		if (error instanceof ContentFormatError) {
			console.error(`Invalid content file ${options.outPath}:`);
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		if (error instanceof DeepSeekError || error instanceof ExtractionError) {
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	}
}

void main(process.argv.slice(2));
