import { resolve } from 'node:path';
import { DEFAULT_CONTENT_FILE, nextValue } from '../content-cli';
import { ContentFormatError } from '../import/content';
import { deepSeekConfigFromEnv, DeepSeekError } from './deepseek';
import { extractContent, formatExtractionReport } from './extract';
import { ExtractionError } from './fields';

const USAGE = `Usage: pnpm extract:content <brief.pdf> [options]

Options:
  --syllabus <pdf>             Syllabus table PDF; assigns Sides through a local cache
  --out <path>                 Output YAML (default: _local/content.yaml at the repo root)
  --overwrite-existing-topics  Reprocess Topics already present in the output file
  --help                       Show this message

Extraction turns the Brief PDF into importable content YAML: it detects
Sections and Topics, authors the six Fields per Topic with DeepSeek, and
validates the result against the import schema before writing. Re-runs skip
Topics already in the output file and merge, preserving Groups and authored
content; an interactive run asks before overwriting, a piped run never does.
Sides come only from the Syllabus: --syllabus parses the table into a local
syllabus-cache.json beside the output (always rebuilt), a run without the flag
reuses an existing cache, and neither leaves every Side unset. It never opens
the database, so no instance flag is needed. Set DEEPSEEK_API_KEY (and
optionally DEEPSEEK_API_BASE) in the root .env. The YAML shape is specified in
docs/content-format.md.`;

type Options = {
	briefPath: string;
	outPath: string;
	syllabusPath?: string;
	overwriteExistingTopics: boolean;
};

/** Hand-rolled flags: one Brief PDF positional, --syllabus, --out, --overwrite-existing-topics, --help; anything else is unknown. */
function parseArgs(argv: string[]): Options | null {
	if (argv.includes('--help')) {
		console.log(USAGE);
		process.exit(0);
	}

	try {
		let briefPath: string | null = null;
		let outPath = DEFAULT_CONTENT_FILE;
		let syllabusPath: string | undefined;
		let overwriteExistingTopics = false;
		for (let index = 0; index < argv.length; index += 1) {
			const argument = argv[index];
			if (argument === '--syllabus') {
				syllabusPath = nextValue(argv, ++index, '--syllabus');
				continue;
			}
			if (argument === '--out') {
				outPath = nextValue(argv, ++index, '--out');
				continue;
			}
			if (argument === '--overwrite-existing-topics') {
				overwriteExistingTopics = true;
				continue;
			}
			if (argument.startsWith('--')) throw new Error(`Unknown argument: ${argument}`);
			if (briefPath) throw new Error(`Unexpected extra argument: ${argument}`);
			briefPath = argument;
		}
		if (!briefPath) throw new Error('A Brief PDF path is required.');
		return {
			briefPath: resolve(briefPath),
			outPath: resolve(outPath),
			syllabusPath: syllabusPath ? resolve(syllabusPath) : undefined,
			overwriteExistingTopics
		};
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error('');
		console.error(USAGE);
		process.exitCode = 1;
		return null;
	}
}

async function main(argv: string[]): Promise<void> {
	const options = parseArgs(argv);
	if (!options) return;

	try {
		const config = deepSeekConfigFromEnv(process.env);
		const report = await extractContent({
			briefPath: options.briefPath,
			outPath: options.outPath,
			syllabusPath: options.syllabusPath,
			config,
			overwriteExistingTopics: options.overwriteExistingTopics,
			interactive: process.stdin.isTTY === true,
			onProgress: (message) => console.error(message),
			onWarning: (message) => console.error(`Warning: ${message}`)
		});
		console.log(formatExtractionReport(report));
		console.log(`Content written to ${options.outPath}.`);
	} catch (error) {
		if (
			error instanceof DeepSeekError ||
			error instanceof ExtractionError ||
			error instanceof ContentFormatError
		) {
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	}
}

void main(process.argv.slice(2));
