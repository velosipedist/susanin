import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Side } from '@susanin/shared';
import { filledPathBoxes } from './pdf-geometry';

const require = createRequire(import.meta.url);
const PDFJS_ROOT = dirname(require.resolve('pdfjs-dist/package.json'));

/**
 * The local Syllabus cache: flat keys `<sectionNumber>.<itemName>`, values a Side
 * or null (the Syllabus is silent about that item). Parsing fills it from the
 * table; an admin may hand-edit it to correct mismatches, including nulling a Side.
 */
export type SyllabusCache = Record<string, Side | null>;

/** One positioned text fragment from the page's content stream. */
type Item = { str: string; x: number; y: number; w: number; h: number };

/** One table column: its x-range, the Side it assigns (commentary columns) or the Section-number flag. */
type Column = { minX: number; maxX: number; side: Side | null; isNumber: boolean };

/** Column rulings are thin filled vertical rectangles: at most this wide (points). */
const MAX_RULING_WIDTH = 1.5;
/** A ruling spans at least this tall to count as a column boundary, not a corner fragment. */
const MIN_RULING_HEIGHT = 10;
/** Rulings within this horizontal distance are the same boundary. */
const RULING_DEDUPE = 2;
/** Items within this vertical distance share a text line. */
const LINE_TOLERANCE = 2;
/** The Tour's Section numbers run 1–25, matching the import schema. */
const MAX_SECTION_NUMBER = 25;

const NUMBER_HEADER = /^no\.?$/i;
const LEFT_HEADER = /^passengers?'?\s+left$/i;
const SUPPLEMENTARY_HEADER = /^supplementary\b/i;
const RIGHT_HEADER = /^passengers?'?\s+right$/i;
/** A numbered item's marker is a short arabic token ("1", "2.", "4.") set left of its name. */
const ITEM_MARKER = /^\d{1,2}[.)]?$/;
const SECTION_NUMBER = /^\d{1,2}$/;

/**
 * Parses the Syllabus table PDF into the local Side cache. The table's vertical
 * rulings give the column boundaries; the header row labels the three commentary
 * columns left / supplementary / right and the Section-number column. The row
 * number is the Section number; within a commentary column only numbered items
 * become cache entries — their name is the text beside the arabic marker, so
 * sub-bullets (roman numerals), dash items and continuation lines are excluded.
 */
export async function parseSyllabusPdf(data: Uint8Array): Promise<SyllabusCache> {
	const task = getDocument({
		data,
		standardFontDataUrl: join(PDFJS_ROOT, 'standard_fonts') + '/',
		useSystemFonts: true,
		verbosity: 0
	});
	const doc = await task.promise;
	try {
		const cache: SyllabusCache = {};
		let carriedSection: number | null = null;
		for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
			const page = await doc.getPage(pageNumber);
			const items = await pageItems(page);
			const columns = detectColumns(items, rulingBoundaries(await page.getOperatorList()));
			carriedSection = parsePage(items, columns, carriedSection, cache);
		}
		return cache;
	} finally {
		await task.destroy();
	}
}

/** The page's non-empty text fragments with their geometry. */
async function pageItems(page: PDFPageProxy): Promise<Item[]> {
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

/** Sorted, deduplicated x positions of the table's vertical rulings. */
function rulingBoundaries(ops: { fnArray: number[]; argsArray: unknown[] }): number[] {
	const xs = filledPathBoxes(ops)
		.filter((rect) => rect.w <= MAX_RULING_WIDTH && rect.h >= MIN_RULING_HEIGHT)
		.map((rect) => rect.x)
		.sort((left, right) => left - right);
	const boundaries: number[] = [];
	for (const x of xs) {
		if (boundaries.length === 0 || x - boundaries[boundaries.length - 1] > RULING_DEDUPE) {
			boundaries.push(x);
		}
	}
	return boundaries;
}

/** Builds the columns between adjacent rulings and labels them from the header row. */
function detectColumns(items: Item[], boundaries: number[]): Column[] {
	const columns: Column[] = [];
	for (let index = 0; index + 1 < boundaries.length; index += 1) {
		columns.push({ minX: boundaries[index], maxX: boundaries[index + 1], side: null, isNumber: false });
	}
	for (const item of items) {
		const label = item.str.trim().replace(/[’']/g, "'");
		const center = item.x + item.w / 2;
		const column = columns.find((candidate) => center >= candidate.minX && center < candidate.maxX);
		if (!column) continue;
		if (NUMBER_HEADER.test(label)) column.isNumber = true;
		else if (LEFT_HEADER.test(label)) column.side = 'left';
		else if (SUPPLEMENTARY_HEADER.test(label)) column.side = 'supplementary';
		else if (RIGHT_HEADER.test(label)) column.side = 'right';
	}
	return columns;
}

/**
 * Reads one page's Section numbers and numbered commentary items into the cache.
 * Each item belongs to the closest Section marker at or above it; a page with no
 * marker continues the Section carried from the previous page. Returns the Section
 * active at the page bottom for the next page to carry.
 */
function parsePage(
	items: Item[],
	columns: Column[],
	carriedSection: number | null,
	cache: SyllabusCache
): number | null {
	const numberColumn = columns.find((column) => column.isNumber);
	const markers: Array<{ y: number; number: number }> = [];
	if (numberColumn) {
		for (const item of items) {
			if (!inColumn(item, numberColumn) || !SECTION_NUMBER.test(item.str.trim())) continue;
			const number = Number(item.str.trim());
			if (number >= 1 && number <= MAX_SECTION_NUMBER) markers.push({ y: item.y, number });
		}
	}
	markers.sort((left, right) => right.y - left.y);

	const found: Array<{ y: number; name: string; side: Side }> = [];
	for (const column of columns) {
		if (!column.side) continue;
		const side = column.side;
		for (const line of clusterByBaseline(items.filter((item) => inColumn(item, column)))) {
			const name = numberedItemName(line);
			if (name) found.push({ y: line[0].y, name, side });
		}
	}
	found.sort((left, right) => right.y - left.y);

	for (const item of found) {
		const above = markers.filter((marker) => marker.y >= item.y - LINE_TOLERANCE);
		const section = above.length > 0 ? above[above.length - 1].number : carriedSection;
		if (section !== null) cache[`${section}.${item.name}`] = item.side;
	}
	return markers.length > 0 ? markers[markers.length - 1].number : carriedSection;
}

/** True when the fragment's left edge falls inside the column's x-range. */
function inColumn(item: Item, column: Column): boolean {
	return item.x >= column.minX && item.x < column.maxX;
}

/**
 * The name of a numbered item: the text beside a leading short arabic marker.
 * A continuation line (one long fragment, even one starting with a digit) or a
 * roman/dash sub-bullet has no such marker and yields null.
 */
function numberedItemName(line: Item[]): string | null {
	if (line.length < 2 || !ITEM_MARKER.test(line[0].str.trim())) return null;
	const name = joinItems(line.slice(1)).replace(/^[-–—]\s*/, '').trim();
	return name || null;
}

/** Groups a column's fragments into visual lines by baseline, top to bottom. */
function clusterByBaseline(items: Item[]): Item[][] {
	const sorted = [...items].sort((left, right) => right.y - left.y || left.x - right.x);
	const clusters: Item[][] = [];
	let current: Item[] = [];
	let currentY = Number.POSITIVE_INFINITY;
	for (const item of sorted) {
		if (current.length > 0 && Math.abs(item.y - currentY) > LINE_TOLERANCE) {
			clusters.push(current);
			current = [];
		}
		if (current.length === 0) currentY = item.y;
		current.push(item);
	}
	if (current.length) clusters.push(current);
	// Within a line, order fragments left to right so the marker is first and the
	// name joins across gaps correctly.
	return clusters.map((cluster) => cluster.sort((left, right) => left.x - right.x));
}

/** Joins a line's fragments, inserting a space across visible gaps, then normalises whitespace. */
function joinItems(cluster: Item[]): string {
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
