import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ExtractionError } from './fields';

const require = createRequire(import.meta.url);
const PDFJS_ROOT = dirname(require.resolve('pdfjs-dist/package.json'));

/** One positioned text fragment from the page's content stream. */
export type Item = { str: string; x: number; y: number; w: number; h: number };

/** Reads a source PDF, naming a missing file as a typed Extraction error. */
export function readPdfFile(path: string, label: string): Uint8Array {
	try {
		return new Uint8Array(readFileSync(path));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new ExtractionError(`${label} not found at ${path}.`);
		}
		throw error;
	}
}

/** Items within this vertical distance share a text line. */
export const LINE_TOLERANCE = 2;

/**
 * Opens a PDF with the standard fonts pdfjs needs and guarantees the loading
 * task is destroyed, even when reading throws. Shared by the Brief and
 * Syllabus parsers.
 */
export async function withPdfDocument<T>(
	data: Uint8Array,
	read: (doc: PDFDocumentProxy) => Promise<T>
): Promise<T> {
	const task = getDocument({
		data,
		standardFontDataUrl: join(PDFJS_ROOT, 'standard_fonts') + '/',
		useSystemFonts: true,
		verbosity: 0
	});
	const doc = await task.promise;
	try {
		return await read(doc);
	} finally {
		await task.destroy();
	}
}

/** The page's non-empty text fragments with their geometry. */
export async function pageItems(page: PDFPageProxy): Promise<Item[]> {
	const content = await page.getTextContent();
	const items: Item[] = [];
	for (const item of content.items) {
		if (!('str' in item) || item.str.trim() === '') continue;
		items.push({
			str: item.str,
			x: item.transform[4] as number,
			y: item.transform[5] as number,
			w: item.width,
			h: item.height
		});
	}
	return items;
}

/**
 * Groups text items into visual lines by baseline, top to bottom. Items within
 * a line keep their sorted order; callers that read a line left to right sort
 * the cluster by x themselves.
 */
export function clusterByBaseline(items: Item[]): Item[][] {
	const sorted = [...items].sort((left, right) => right.y - left.y || left.x - right.x);
	const clusters: Item[][] = [];
	let current: Item[] = [];
	let currentY = Number.POSITIVE_INFINITY;
	for (const item of sorted) {
		if (current.length > 0 && Math.abs(item.y - currentY) > LINE_TOLERANCE) {
			clusters.push(current);
			current = [];
		}
		// The cluster's first item anchors the baseline the rest are compared to.
		if (current.length === 0) currentY = item.y;
		current.push(item);
	}
	if (current.length) clusters.push(current);
	return clusters;
}

/** Joins a line's items, inserting a space across visible gaps, then normalises whitespace. */
export function joinItems(cluster: Item[]): string {
	let text = '';
	let previousEnd: number | null = null;
	for (const item of cluster) {
		const gap = previousEnd === null ? 0 : item.x - previousEnd;
		if (gap > 1 && !text.endsWith(' ') && !item.str.startsWith(' ')) text += ' ';
		text += item.str;
		previousEnd = item.x + item.w;
	}
	return text.replace(/\s+/g, ' ').trim();
}
