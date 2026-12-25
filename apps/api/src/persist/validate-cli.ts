import { parseFileOnlyCliArgs, readContentFile, reportContentLoadFailure } from '../content-cli';
import { formatValidationSummary } from '../content-report';

const USAGE = `Usage: pnpm tour:persist:validate --file <yaml>

Validates one Content file against docs/content-format.md without opening a
database, requiring an instance flag or using the network. The command accepts
only --file and --help and rejects unknown arguments, including --dev and --prod.

Options:
  --file <yaml>     Content file to validate; required, with no default
  --help            Show this message`;

function main(argv: string[]): void {
	const options = parseFileOnlyCliArgs(argv, USAGE, 'Content');
	if (!options) return;

	const loaded = readContentFile(options.filePath);
	if (loaded.status !== 'loaded') {
		reportContentLoadFailure(options.filePath, loaded);
		return;
	}

	console.log(formatValidationSummary(loaded.content));
}

main(process.argv.slice(2));
