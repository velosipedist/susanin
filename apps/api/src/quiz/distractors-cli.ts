import {
	exitOnHelp,
	nextValue,
	rejectUnexpectedArgument,
	reportUsageError
} from '../content-cli';
import { deepSeekConfigFromEnv, DeepSeekError, type DeepSeekConfig } from '../extract/deepseek';
import { ExtractionError } from '../extract/fields';
import { generateQuizDistractors } from './distractors';
import { readQuizFile } from './format';

const USAGE = `Usage: pnpm quiz:parse:distractors --file <yaml>

Options:
  --file <yaml>     Quiz file to author Distractors into; required, with no default
  --help            Show this message

Validates the whole file before writing anything, then authors only the missing
Distractors for every shorthand answer, choice and Slot with DeepSeek. Existing
Distractors are never rewritten, and a Question whose option sets are complete
is skipped, so a rerun spends no model calls. The file is written through a
temporary file and atomic rename after each completed Question, so a crash keeps
every finished Question and loses at most the in-flight one. The command never
opens a database and takes no --dev/--prod flag. Set DEEPSEEK_API_KEY (and
optionally DEEPSEEK_API_BASE) in the root .env. The YAML shape is specified in
docs/quiz-format.md.`;

type Options = { filePath: string };

/** Hand-rolled flags: --file and --help, with no instance flag. */
function parseArgs(argv: string[]): Options | null {
	exitOnHelp(argv, USAGE);

	try {
		let filePath: string | null = null;
		for (let index = 0; index < argv.length; index += 1) {
			const argument = argv[index];
			if (argument === '--file') {
				filePath = nextValue(argv, ++index, '--file');
				continue;
			}
			rejectUnexpectedArgument(argument);
		}
		if (filePath === null) {
			throw new Error('A Quiz file path is required: pass --file <yaml>.');
		}
		return { filePath };
	} catch (error) {
		reportUsageError(error, USAGE);
		return null;
	}
}

async function main(argv: string[]): Promise<void> {
	const options = parseArgs(argv);
	if (!options) return;

	const loaded = readQuizFile(options.filePath);
	if (loaded.status !== 'loaded') {
		if (loaded.status === 'missing') {
			console.error(`Quiz file not found at ${options.filePath}.`);
		} else {
			console.error(`Invalid quiz file ${options.filePath}:`);
			console.error(loaded.error.message);
		}
		process.exitCode = 1;
		return;
	}

	// The key is checked before any model call or write, including for an
	// already complete file so the command's configuration is predictable.
	let config: DeepSeekConfig;
	try {
		config = deepSeekConfigFromEnv(process.env);
	} catch (error) {
		if (error instanceof DeepSeekError) {
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	}

	try {
		const report = await generateQuizDistractors({
			filePath: options.filePath,
			quiz: loaded.quiz,
			config,
			onProgress: (message) => console.error(message)
		});
		if (report.generated === 0) {
			console.log(`No missing Distractors in ${options.filePath}; nothing was generated.`);
			return;
		}
		console.log(
			`Generated ${report.generated} Distractor(s) for ${report.questionsCompleted} ` +
				`Question(s) in ${options.filePath}.`
		);
		if (report.questionsSkipped > 0) {
			console.log(`Skipped ${report.questionsSkipped} complete Question(s).`);
		}
	} catch (error) {
		if (error instanceof DeepSeekError || error instanceof ExtractionError) {
			console.error(error.message);
			process.exitCode = 1;
			return;
		}
		throw error;
	}
}

void main(process.argv.slice(2));
