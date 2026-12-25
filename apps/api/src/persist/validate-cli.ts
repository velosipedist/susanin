import {
	exitOnHelp,
	nextValue,
	readContentFile,
	rejectUnexpectedArgument,
	reportInvalidContent,
	reportUsageError
} from '../content-cli';
import { formatValidationSummary } from '../content-report';

const USAGE = `Usage: pnpm tour:persist:validate --file <yaml>

Validates one Content file against docs/content-format.md without opening a
database, requiring an instance flag or using the network. The command accepts
only --file and --help and rejects unknown arguments, including --dev and --prod.

Options:
  --file <yaml>     Content file to validate; required, with no default
  --help            Show this message`;

type ValidateOptions = {
	filePath: string;
};

/** Reads a required --file and rejects every other argument except --help. */
function parseArgs(argv: string[]): ValidateOptions | null {
	exitOnHelp(argv, USAGE);

	try {
		let filePath: string | null = null;
		for (let index = 0; index < argv.length; index += 1) {
			const argument = argv[index];
			if (argument === '--file') {
				if (filePath !== null) {
					throw new Error('--file may be passed only once.');
				}
				filePath = nextValue(argv, ++index, '--file');
				continue;
			}
			rejectUnexpectedArgument(argument);
		}

		if (filePath === null) {
			throw new Error('A Content file path is required: pass --file <yaml>.');
		}

		return { filePath };
	} catch (error) {
		reportUsageError(error, USAGE);
		return null;
	}
}

function main(argv: string[]): void {
	const options = parseArgs(argv);
	if (!options) return;

	const loaded = readContentFile(options.filePath);
	if (loaded.status === 'missing') {
		console.error(`Content file not found at ${options.filePath}.`);
		process.exitCode = 1;
		return;
	}
	if (loaded.status === 'invalid') {
		reportInvalidContent(options.filePath, loaded.error);
		return;
	}

	console.log(formatValidationSummary(loaded.content));
}

main(process.argv.slice(2));
