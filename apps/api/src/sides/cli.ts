import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { nextValue, reportUsageError } from '../content-cli';
import { ExtractionError } from '../extract/fields';
import { readPdfFile } from '../extract/pdf-text';
import { writeSyllabusCache } from '../extract/syllabus';
import { parseSyllabusPdf, type SyllabusCache } from '../extract/syllabus-pdf';
import { formatPipelineChecklist } from '../pipeline/checklist';

const USAGE = `Usage: pnpm tour:parse:sides --syllabus <pdf> --out <json> [--force]

Options:
  --syllabus <pdf>   Syllabus table PDF to parse
  --out <json>       Output Sides cache (flat "<section>.<item>" to Side or null)
  --force            Overwrite an existing Sides cache
  --help             Show this message

Parses the Syllabus PDF into the hand-editable Sides cache. It writes only that
cache, never opens a database, and needs no --dev/--prod flag. Without --force
an existing cache is left untouched so hand edits survive an accidental rerun.`;

type Options = {
	syllabusPath: string;
	outPath: string;
	force: boolean;
};

/** Hand-rolled flags: --syllabus, --out, --force, --help; anything else is unknown. */
function parseArgs(argv: string[]): Options | null {
	if (argv.includes('--help')) {
		console.log(USAGE);
		process.exit(0);
	}

	try {
		let syllabusPath: string | null = null;
		let outPath: string | null = null;
		let force = false;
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
			if (argument === '--force') {
				force = true;
				continue;
			}
			if (argument.startsWith('--')) throw new Error(`Unknown argument: ${argument}`);
			throw new Error(`Unexpected extra argument: ${argument}`);
		}
		if (!syllabusPath) throw new Error('A Syllabus PDF path is required.');
		if (!outPath) throw new Error('An output path is required.');
		return {
			syllabusPath: resolve(syllabusPath),
			outPath: resolve(outPath),
			force
		};
	} catch (error) {
		reportUsageError(error, USAGE);
		return null;
	}
}

/**
 * Parses the Syllabus PDF, turning pdfjs's invalid-document error into an
 * Extraction error naming the path. A missing file is already typed by
 * readPdfFile.
 */
async function parseSyllabusFile(path: string): Promise<SyllabusCache> {
	const data = readPdfFile(path, 'Syllabus PDF');
	try {
		return await parseSyllabusPdf(data);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new ExtractionError(`Could not read the Syllabus PDF at ${path}: ${reason}`);
	}
}

async function main(argv: string[]): Promise<void> {
	const options = parseArgs(argv);
	if (!options) return;

	if (!options.force && existsSync(options.outPath)) {
		console.error(
			`The Sides cache already exists at ${options.outPath}; use --force to overwrite it.`
		);
		process.exitCode = 1;
		return;
	}

	try {
		const cache = await parseSyllabusFile(options.syllabusPath);
		writeSyllabusCache(options.outPath, cache);
		console.log(`Sides cache written to ${options.outPath}.`);
		console.log('');
		console.log(formatPipelineChecklist({ completed: ['parse-sides'], next: 'parse-topics' }));
	} catch (error) {
		if (error instanceof ExtractionError) {
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	}
}

void main(process.argv.slice(2));
