import { resolve } from 'node:path';
import { nextValue, reportInvalidContent, reportUsageError } from '../content-cli';
import { formatContentReport } from '../content-report';
import { deepSeekConfigFromEnv, DeepSeekError } from '../extract/deepseek';
import { ExtractionError } from '../extract/fields';
import { ContentFormatError } from '../import/content';
import { formatPipelineChecklist, PipelinePrerequisiteError } from '../pipeline/checklist';
import { parseTopics } from './parse-topics';

const USAGE = `Usage: pnpm tour:parse:topics --brief <pdf> --sides <json> --out <yaml>

Options:
  --brief <pdf>               Brief PDF to detect Sections and Topics from
  --sides <json>              Sides cache from tour:parse:sides; every Side is re-derived from it
  --out <yaml>                Content file to create or update
  --force-regenerate-fields   Re-author the Fields of Topics already in the file
  --help                      Show this message

Parses the Brief into the Content file, authors every new Topic's six Fields with
DeepSeek, and takes every Side from the Sides cache (unmatched Topics stay unset
with a warning). Existing Topics under the same Section number and name keep
their Fields, existing Sections keep their group assignment, and newly detected
Sections are split evenly across Groups A–E. A rerun therefore spends no model
calls unless --force-regenerate-fields is passed. The file is written through an
atomic rename after each completed Topic. No path has a default and the command
never opens a database, so it needs no --dev/--prod flag. Set DEEPSEEK_API_KEY
(and optionally DEEPSEEK_API_BASE) in the root .env.`;

type Options = {
	briefPath: string;
	sidesPath: string;
	outPath: string;
	forceRegenerateFields: boolean;
};

/** Hand-rolled flags: --brief, --sides, --out, --force-regenerate-fields, --help. */
function parseArgs(argv: string[]): Options | null {
	if (argv.includes('--help')) {
		console.log(USAGE);
		process.exit(0);
	}

	try {
		let briefPath: string | null = null;
		let sidesPath: string | null = null;
		let outPath: string | null = null;
		let forceRegenerateFields = false;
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
			if (argument === '--force-regenerate-fields') {
				forceRegenerateFields = true;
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
			outPath: resolve(outPath),
			forceRegenerateFields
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
		console.log(formatContentReport(report, 'Parsed'));
		console.log(`Content written to ${options.outPath}.`);
		console.log('');
		console.log(
			formatPipelineChecklist({
				completed: ['parse-sides', 'parse-topics'],
				next: 'persist'
			})
		);
	} catch (error) {
		if (error instanceof PipelinePrerequisiteError) {
			console.error(
				formatPipelineChecklist({
					current: 'parse-topics',
					missing: { step: error.pipelineStep, detail: error.message }
				})
			);
			process.exitCode = 1;
			return;
		}
		if (error instanceof ContentFormatError) {
			reportInvalidContent(options.outPath, error);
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
