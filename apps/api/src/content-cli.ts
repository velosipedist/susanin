import { readFileSync } from 'node:fs';
import { ContentFormatError, parseContent, type ContentFile } from './content';
import type { DatabaseReadiness } from './db';
import { INSTANCE_FLAGS, instanceFromArgv, INSTANCE_REQUIRED_MESSAGE, type Instance } from './instance';

export type FileCliOptions = {
	filePath: string;
};

export type InstanceFileCliOptions = FileCliOptions & {
	instance: Instance;
};

/**
 * Parses the arguments every file-only CLI shares: a required --file, --help,
 * and nothing else. `fileKind` names the file in the missing-path error
 * ("Content", "Quiz"). A parse error prints the message and the usage text,
 * sets a failing exit code and returns null; the caller then returns without
 * touching anything.
 */
export function parseFileOnlyCliArgs(
	argv: string[],
	usage: string,
	fileKind: string
): FileCliOptions | null {
	exitOnHelp(argv, usage);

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
			throw new Error(`A ${fileKind} file path is required: pass --file <yaml>.`);
		}

		return { filePath };
	} catch (error) {
		reportUsageError(error, usage);
		return null;
	}
}

/**
 * Parses the arguments every instance-targeted file CLI shares: exactly one
 * instance flag, a required --file, --help, and nothing else. `fileKind` names
 * the file in the missing-path error ("Content", "Quiz"). A parse error prints
 * the message and the usage text, sets a failing exit code and returns null;
 * the caller then returns without touching anything.
 */
export function parseInstanceFileCliArgs(
	argv: string[],
	usage: string,
	fileKind: string
): InstanceFileCliOptions | null {
	exitOnHelp(argv, usage);

	try {
		const instance = instanceFromArgv(argv);
		if (!instance) {
			throw new Error(INSTANCE_REQUIRED_MESSAGE);
		}

		let filePath: string | null = null;
		for (let index = 0; index < argv.length; index += 1) {
			const argument = argv[index];
			if (INSTANCE_FLAGS.includes(argument)) {
				// Already consumed by instanceFromArgv above.
				continue;
			}
			if (argument === '--file') {
				if (filePath !== null) {
					throw new Error('--file may be passed only once.');
				}
				filePath = nextValue(argv, ++index, '--file');
				continue;
			}
			throw new Error(`Unknown argument: ${argument}`);
		}

		if (filePath === null) {
			throw new Error(`A ${fileKind} file path is required: pass --file <yaml>.`);
		}

		return { instance, filePath };
	} catch (error) {
		reportUsageError(error, usage);
		return null;
	}
}

/** Prints the command's usage and exits zero when --help was passed. */
export function exitOnHelp(argv: readonly string[], usage: string): void {
	if (!argv.includes('--help')) return;
	console.log(usage);
	process.exit(0);
}

/** Rejects an argument no flag consumed: an unknown flag or an unexpected bare word. */
export function rejectUnexpectedArgument(argument: string): never {
	if (argument.startsWith('--')) throw new Error(`Unknown argument: ${argument}`);
	throw new Error(`Unexpected extra argument: ${argument}`);
}

/** Reports an argument error with the command's usage text and a failing exit code. */
export function reportUsageError(error: unknown, usage: string): void {
	console.error(error instanceof Error ? error.message : String(error));
	console.error('');
	console.error(usage);
	process.exitCode = 1;
}

/** Explains why an instance database cannot be used yet. */
export function databaseNotReadyDetail(
	instance: Instance,
	file: string,
	readiness: Exclude<DatabaseReadiness, { status: 'ready' }>
): string {
	return readiness.status === 'missing'
		? `The ${instance} database does not exist at ${file}.`
		: `The ${instance} database is not initialized: ${readiness.reason}.`;
}

/**
 * Reports a missing or uninitialized instance database and points at db:init.
 * The caller returns without creating or migrating anything.
 */
export function reportDatabaseNotReady(
	instance: Instance,
	file: string,
	readiness: Exclude<DatabaseReadiness, { status: 'ready' }>
): void {
	console.error(databaseNotReadyDetail(instance, file, readiness));
	console.error(`Run pnpm db:init --${instance} first.`);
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

/** Reports a missing or invalid Content file and sets a failing exit code. */
export function reportContentLoadFailure(
	filePath: string,
	loaded: Exclude<ContentLoadResult, { status: 'loaded' }>
): void {
	if (loaded.status === 'missing') {
		console.error(`Content file not found at ${filePath}.`);
		process.exitCode = 1;
		return;
	}
	reportInvalidContent(filePath, loaded.error);
}

/** Reads a Content file once; a missing or invalid file is a status, not a throw. */
export function readContentFile(filePath: string): ContentLoadResult {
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

/** The path following a flag; a missing path or another flag is an error. */
export function nextValue(argv: string[], index: number, flag: string): string {
	const value = argv[index];
	if (!value || value.startsWith('--')) {
		throw new Error(`${flag} needs a path.`);
	}
	return value;
}
