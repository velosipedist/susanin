import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Writes through a sibling temp file, then renames so readers see whole files only. */
export function writeFileAtomically(filePath: string, text: string): void {
	mkdirSync(dirname(filePath), { recursive: true });
	const tempPath = `${filePath}.tmp`;
	writeFileSync(tempPath, text, 'utf8');
	renameSync(tempPath, filePath);
}
