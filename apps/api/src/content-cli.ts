import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ContentFormatError, parseContent, type ContentFile } from './import/content';
import {
	INSTANCE_FLAGS,
	instanceFromArgv,
	INSTANCE_REQUIRED_MESSAGE,
	type Instance
} from './instance';

/** The default content file lives in gitignored _local/ at the repo root. */
export const DEFAULT_CONTENT_FILE = fileURLToPath(
	new URL('../../../_local/content.yaml', import.meta.url)
);

export const FILE_OPTION_USAGE =
	'  --file <path>      YAML content file (default: _local/content.yaml at the repo root)';

export type ContentCliOptions = {
	instance: Instance;
	filePath: string;
	/** The caller's own boolean flags that were present, e.g. --reset-progress. */
	flags: ReadonlySet<string>;
};

export type ContentCliParseOptions = {
	/** The caller's own boolean flags that are accepted, e.g. --reset-progress. */
	booleanFlags?: readonly string[];
	/** When true, --file is required instead of defaulting to _local/content.yaml. */
	requireFile?: boolean;
};

/**
 * Parses the arguments every content CLI shares: exactly one instance flag,
 * --file, --help, and the caller's own boolean flags. Anything else is an
 * unknown argument. A parse error prints the message and the usage text, sets
 * a failing exit code and returns null; the caller then returns without
 * touching anything.
 */
export function parseContentCliArgs(
	argv: string[],
	usage: string,
	options: ContentCliParseOptions = {}
): ContentCliOptions | null {
	const { booleanFlags = [], requireFile = false } = options;
	if (argv.includes('--help')) {
		console.log(usage);
		process.exit(0);
	}

	try {
		const instance = instanceFromArgv(argv);
		if (!instance) {
			throw new Error(INSTANCE_REQUIRED_MESSAGE);
		}

		let filePath: string | null = requireFile ? null : DEFAULT_CONTENT_FILE;
		const flags = new Set<string>();

		for (let index = 0; index < argv.length; index += 1) {
			const argument = argv[index];
			if (INSTANCE_FLAGS.includes(argument)) {
				// Already consumed by instanceFromArgv above.
				continue;
			}
			if (argument === '--file') {
				filePath = nextValue(argv, ++index, '--file');
				continue;
			}
			if (booleanFlags.includes(argument)) {
				flags.add(argument);
				continue;
			}
			throw new Error(`Unknown argument: ${argument}`);
		}

		if (filePath === null) {
			throw new Error('A Content file path is required: pass --file <yaml>.');
		}

		return { instance, filePath, flags };
	} catch (error) {
		reportUsageError(error, usage);
		return null;
	}
}

/** Reports an argument error with the command's usage text and a failing exit code. */
export function reportUsageError(error: unknown, usage: string): void {
	console.error(error instanceof Error ? error.message : String(error));
	console.error('');
	console.error(usage);
	process.exitCode = 1;
}

/** Reports an invalid Content file, naming its path and the offending lines. */
export function reportInvalidContent(filePath: string, error: ContentFormatError): void {
	console.error(`Invalid content file ${filePath}:`);
	console.error(error.message);
	process.exitCode = 1;
}

export type ContentLoadResult =
	| { status: 'loaded'; content: ContentFile }
	| { status: 'missing' }
	| { status: 'invalid'; error: ContentFormatError };

/** Reads a Content file once; a missing or invalid file is a status, not a throw. */
function readContentFile(filePath: string): ContentLoadResult {
	let text: string;
	try {
		text = readFileSync(filePath, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
		throw error;
	}

	try {
		return { status: 'loaded', content: parseContent(text) };
	} catch (error) {
		if (error instanceof ContentFormatError) return { status: 'invalid', error };
		throw error;
	}
}

/**
 * Reads and validates the content file with the reporting the content commands
 * share: a missing file is a warning and keeps a successful exit, an invalid
 * file names the path and the offending lines and sets a failing exit code.
 * The caller proceeds only on 'loaded'. Any other error propagates.
 */
export function loadContentFile(filePath: string): ContentLoadResult {
	const read = readContentFile(filePath);
	if (read.status === 'missing') {
		console.warn(`Warning: content file not found at ${filePath}; nothing was imported.`);
	} else if (read.status === 'invalid') {
		reportInvalidContent(filePath, read.error);
	}
	return read;
}

/**
 * Reads and validates the Content file for a command that cannot proceed
 * without it. A missing or invalid file names the path, sets a failing exit
 * code and points at tour:parse:topics; the caller touches nothing.
 */
export function loadRequiredContentFile(filePath: string): ContentFile | null {
	const read = readContentFile(filePath);
	if (read.status === 'loaded') return read.content;

	if (read.status === 'missing') {
		console.error(`Content file not found at ${filePath}.`);
		console.error(
			'Run pnpm tour:parse:topics --brief <pdf> --sides <json> --out <yaml> first, or pass an existing --file.'
		);
	} else {
		reportInvalidContent(filePath, read.error);
		console.error(
			'Fix the file or regenerate it with pnpm tour:parse:topics --brief <pdf> --sides <json> --out <yaml>.'
		);
	}
	process.exitCode = 1;
	return null;
}

/** The value following a path flag; a missing value or another flag is an error. */
export function nextValue(argv: string[], index: number, flag: string): string {
	const value = argv[index];
	if (!value || value.startsWith('--')) {
		throw new Error(`${flag} needs a path.`);
	}
	return value;
}
