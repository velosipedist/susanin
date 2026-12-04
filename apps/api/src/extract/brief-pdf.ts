import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, OPS, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);
const PDFJS_ROOT = dirname(require.resolve('pdfjs-dist/package.json'));

/** One detected Topic: its heading name and the Brief prose beneath it. */
export type ExtractedTopic = { name: string; text: string };

/** One detected Section, in route order, with its Topics in document order. */
export type ExtractedSection = { number: number; name: string; topics: ExtractedTopic[] };

/** A text line reduced to its joined string and bounding box. */
type Line = {
	text: string;
	baseline: number;
	minX: number;
	maxX: number;
	height: number;
	page: number;
	underlined: boolean;
};

/** One positioned text fragment from the page's content stream. */
type Item = { str: string; x: number; y: number; w: number; h: number };

/** A thin filled rectangle in absolute page coordinates. */
type Rect = { x: number; y: number; w: number; h: number };

const SECTION_HEADING = /^section\s+(\d{1,2})\s*[–—−-]\s*(.+)$/i;
const BACK_MATTER =
	/^(introduction|background|appendix|appendices|bibliography|glossary|index|references|further reading|sources)\b/i;
const TOC_LEADER = /\.{3,}|…/;
const PAGE_ARTIFACT = /^(?:page\s+)?(?:\d+|[ivxlcdm]+)$/i;

/** Topic names are standalone lines of 3–90 characters; back-matter headings share the cap. */
const MIN_TOPIC_NAME_LENGTH = 3;
const MAX_TOPIC_NAME_LENGTH = 90;
/** A Section heading may run longer than a Topic name, but stays a standalone line. */
const MAX_SECTION_HEADING_LENGTH = 120;
/** The Tour's Section numbers run 1–25, matching the import schema. */
const MAX_SECTION_NUMBER = 25;

/** Underlines are filled rectangles at most this tall (points). */
const MAX_UNDERLINE_HEIGHT = 3;
const MIN_UNDERLINE_WIDTH = 8;
/** An underline must span at least this fraction of both the line and the rectangle. */
const MIN_UNDERLINE_COVERAGE = 0.6;
/** An underline's top edge may sit this far above the line's baseline (points). */
const UNDERLINE_TOP_RISE = 1;
/** An underline's top edge may sit this far below the line's baseline (points). */
const UNDERLINE_TOP_DROP = 5;
/** Items within this vertical distance share a text line. */
const LINE_TOLERANCE = 2;
/** A gap larger than this multiple of the line height starts a new paragraph. */
const PARAGRAPH_GAP_FACTOR = 1.8;
/** A superscript fragment is at most this fraction of its line's height. */
const SUPERSCRIPT_HEIGHT_RATIO = 0.8;
/** A superscript's baseline rises at most this fraction of its line's height. */
const SUPERSCRIPT_RISE_RATIO = 0.75;
/** A superscript spans at most this fraction of its line's width. */
const SUPERSCRIPT_WIDTH_RATIO = 0.25;
/** A wrapped Section name's continuation keeps at least this fraction of the heading's height. */
const HEADING_HEIGHT_RATIO = 0.8;

/**
 * Reads the Brief PDF's text and geometry and detects Sections and Topics.
 * Sections are standalone `Section N – name` lines, wrapped names joined;
 * Topics are standalone underlined lines of 3–90 characters, their content the
 * paragraphs up to the next heading. Front matter, back matter and
 * table-of-contents leaders are ignored, and PDF artifacts such as split
 * superscripts are cleaned so the Brief text reads clean English. The heading
 * heuristics reuse the earlier text importer's rules.
 */
export async function parseBriefPdf(data: Uint8Array): Promise<ExtractedSection[]> {
	const task = getDocument({
		data,
		standardFontDataUrl: join(PDFJS_ROOT, 'standard_fonts') + '/',
		useSystemFonts: true,
		verbosity: 0
	});
	const doc = await task.promise;
	try {
		const lines: Line[] = [];
		for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
			const page = await doc.getPage(pageNumber);
			lines.push(...(await pageLines(page, pageNumber)));
		}
		return detectSections(lines);
	} finally {
		await task.destroy();
	}
}

/** Builds the page's text lines and marks the ones a thin filled rectangle underlines. */
async function pageLines(page: PDFPageProxy, pageNumber: number): Promise<Line[]> {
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

	const rects = filledRects(await page.getOperatorList());
	const lines: Line[] = [];
	for (const cluster of mergeSuperscripts(clusterByBaseline(items))) {
		cluster.sort((left, right) => left.x - right.x);
		const text = joinItems(cluster);
		if (!text) continue;
		const { baseline, minX, maxX, height } = clusterStats(cluster);
		const line: Line = { text, baseline, minX, maxX, height, page: pageNumber, underlined: false };
		line.underlined = rects.some((rect) => underlines(rect, line));
		lines.push(line);
	}
	return lines;
}

/** A cluster's mean baseline, tallest item and horizontal span. */
function clusterStats(cluster: Item[]): { baseline: number; height: number; minX: number; maxX: number } {
	return {
		baseline: cluster.reduce((sum, item) => sum + item.y, 0) / cluster.length,
		height: Math.max(...cluster.map((item) => item.h)),
		minX: Math.min(...cluster.map((item) => item.x)),
		maxX: Math.max(...cluster.map((item) => item.x + item.w))
	};
}

/**
 * Merges raised superscript fragments — the "nd" of "2nd" that the PDF's
 * kerning splits onto its own baseline — back into the line they belong to,
 * by x position, so the Brief text reads clean English. A fragment is a short,
 * small cluster sitting just above a wider line's baseline, inside its span.
 */
function mergeSuperscripts(clusters: Item[][]): Item[][] {
	const stats = clusters.map(clusterStats);
	const consumed = new Set<number>();
	for (let index = 0; index < clusters.length; index += 1) {
		if (consumed.has(index)) continue;
		const fragment = stats[index];
		let target = -1;
		let bestRise = Number.POSITIVE_INFINITY;
		for (let candidate = 0; candidate < clusters.length; candidate += 1) {
			if (candidate === index || consumed.has(candidate)) continue;
			const line = stats[candidate];
			const rise = fragment.baseline - line.baseline;
			if (rise <= LINE_TOLERANCE || rise > SUPERSCRIPT_RISE_RATIO * line.height) continue;
			if (fragment.height > SUPERSCRIPT_HEIGHT_RATIO * line.height) continue;
			if (fragment.minX < line.minX - 1 || fragment.maxX > line.maxX + 1) continue;
			if (fragment.maxX - fragment.minX > SUPERSCRIPT_WIDTH_RATIO * (line.maxX - line.minX)) continue;
			if (rise < bestRise) {
				bestRise = rise;
				target = candidate;
			}
		}
		if (target >= 0) {
			clusters[target].push(...clusters[index]);
			consumed.add(index);
			stats[target] = clusterStats(clusters[target]);
		}
	}
	return clusters.filter((_, index) => !consumed.has(index));
}

/** Groups text items into visual lines by baseline, top to bottom. */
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
		// The cluster's first item anchors the baseline the rest are compared to.
		if (current.length === 0) currentY = item.y;
		current.push(item);
	}
	if (current.length) clusters.push(current);
	return clusters;
}

/** Joins a line's items, inserting a space across visible gaps, then normalises whitespace. */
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

/** True when a thin filled rectangle sits just below the line and spans most of it. */
function underlines(rect: Rect, line: Line): boolean {
	const top = rect.y + rect.h;
	const vertical = top <= line.baseline + UNDERLINE_TOP_RISE && top >= line.baseline - UNDERLINE_TOP_DROP;
	const overlap = Math.min(line.maxX, rect.x + rect.w) - Math.max(line.minX, rect.x);
	const horizontal =
		overlap >= MIN_UNDERLINE_COVERAGE * (line.maxX - line.minX) &&
		overlap >= MIN_UNDERLINE_COVERAGE * rect.w;
	return vertical && horizontal;
}

/**
 * Collects thin filled rectangles from the content stream. pdf-lib and most
 * producers emit a constructPath carrying [paintOp, path, minMax]; the local
 * bounding box is transformed by the accumulated CTM into page coordinates.
 */
function filledRects(ops: { fnArray: number[]; argsArray: unknown[] }): Rect[] {
	const rects: Rect[] = [];
	let ctm: number[] = [1, 0, 0, 1, 0, 0];
	const stack: number[][] = [];
	const fillOps = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke]);

	for (let index = 0; index < ops.fnArray.length; index += 1) {
		const fn = ops.fnArray[index];
		const args = ops.argsArray[index] as number[] | number[][] | undefined;
		if (fn === OPS.save) {
			stack.push([...ctm]);
		} else if (fn === OPS.restore) {
			ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
		} else if (fn === OPS.transform) {
			ctm = multiplyMatrices(ctm, args as number[]);
		} else if (fn === OPS.constructPath && Array.isArray(args)) {
			const paint = args[0] as number;
			// pdfjs passes minMax as a plain array or a Float32Array.
			const minMax = args[2] as ArrayLike<number> | undefined;
			if (!fillOps.has(paint) || !minMax || minMax.length < 4) continue;
			const box = transformBox(minMax, ctm);
			const w = box.maxX - box.minX;
			const h = box.maxY - box.minY;
			if (h <= MAX_UNDERLINE_HEIGHT && h >= 0 && w >= MIN_UNDERLINE_WIDTH) {
				rects.push({ x: box.minX, y: box.minY, w, h });
			}
		}
	}
	return rects;
}

/** Concatenates two affine matrices: the argument is applied to the point first. */
function multiplyMatrices(left: number[], right: number[]): number[] {
	const [a1, b1, c1, d1, e1, f1] = left;
	const [a2, b2, c2, d2, e2, f2] = right;
	return [
		a1 * a2 + c1 * b2,
		b1 * a2 + d1 * b2,
		a1 * c2 + c1 * d2,
		b1 * c2 + d1 * d2,
		a1 * e2 + c1 * f2 + e1,
		b1 * e2 + d1 * f2 + f1
	];
}

/** Transforms a local [minX, minY, maxX, maxY] box by the CTM into page coordinates. */
function transformBox(minMax: ArrayLike<number>, ctm: number[]): { minX: number; minY: number; maxX: number; maxY: number } {
	const [a, b, c, d, e, f] = ctm;
	const corners = [
		[minMax[0], minMax[1]],
		[minMax[2], minMax[1]],
		[minMax[0], minMax[3]],
		[minMax[2], minMax[3]]
	];
	const xs = corners.map(([x, y]) => a * x + c * y + e);
	const ys = corners.map(([x, y]) => b * x + d * y + f);
	return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** Walks the ordered lines, opening Sections at headings and Topics at underlined lines. */
function detectSections(lines: Line[]): ExtractedSection[] {
	const sections = new Map<number, ExtractedSection>();
	let current: ExtractedSection | null = null;
	let pending: { topic: ExtractedTopic; lines: Line[]; last: Line; open: boolean } | null = null;

	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		const text = line.text;
		const heading = readSectionHeading(text);
		if (heading) {
			// A long name wraps onto adjacent continuation lines in the heading font.
			let name = heading.name;
			let last = line;
			while (index + 1 < lines.length && continuesSectionName(last, lines[index + 1])) {
				index += 1;
				last = lines[index];
				name = `${name} ${last.text}`.replace(/\s+/g, ' ').trim();
			}
			let section = sections.get(heading.number);
			if (!section) {
				section = { number: heading.number, name, topics: [] };
				sections.set(heading.number, section);
			} else {
				// A repeated heading for the same Section refreshes its name.
				section.name = name;
			}
			current = section;
			pending = null;
			continue;
		}

		if (text.length <= MAX_TOPIC_NAME_LENGTH && BACK_MATTER.test(text)) {
			current = null;
			pending = null;
			continue;
		}

		if (current && line.underlined && isTopicName(text)) {
			if (pending && pending.open && adjacent(pending.last, line)) {
				pending.topic.name = `${pending.topic.name} ${text}`.replace(/\s+/g, ' ').trim();
				pending.last = line;
			} else {
				const topic: ExtractedTopic = { name: text, text: '' };
				current.topics.push(topic);
				pending = { topic, lines: [], last: line, open: true };
			}
			continue;
		}

		if (pending) pending.open = false;
		if (current && pending && !PAGE_ARTIFACT.test(text)) {
			pending.lines.push(line);
			pending.topic.text = joinParagraphs(pending.lines);
		}
	}

	return [...sections.values()].sort((left, right) => left.number - right.number);
}

/** Recognises a standalone `Section N – name` line within the Tour's 1–25 range. */
function readSectionHeading(text: string): { number: number; name: string } | null {
	if (text.length > MAX_SECTION_HEADING_LENGTH || TOC_LEADER.test(text)) return null;
	const match = SECTION_HEADING.exec(text);
	if (!match) return null;
	const number = Number(match[1]);
	if (!Number.isInteger(number) || number < 1 || number > MAX_SECTION_NUMBER) return null;
	const name = match[2].replace(/\s+/g, ' ').trim();
	return name ? { number, name } : null;
}

/** A Topic name is an underlined standalone line of 3–90 characters, not a page artifact. */
function isTopicName(text: string): boolean {
	return (
		text.length >= MIN_TOPIC_NAME_LENGTH &&
		text.length <= MAX_TOPIC_NAME_LENGTH &&
		!PAGE_ARTIFACT.test(text)
	);
}

/**
 * A wrapped Section name continues on the next line when it stays on the page,
 * sits within line spacing (no paragraph gap), keeps the heading's font size,
 * and is not underlined, another heading, back matter, a page artifact or a
 * prose sentence ending in punctuation — the earlier importer's heading rule.
 */
function continuesSectionName(heading: Line, next: Line): boolean {
	return (
		next.page === heading.page &&
		!next.underlined &&
		next.height >= HEADING_HEIGHT_RATIO * heading.height &&
		heading.baseline - next.baseline <= PARAGRAPH_GAP_FACTOR * next.height &&
		readSectionHeading(next.text) === null &&
		!BACK_MATTER.test(next.text) &&
		!PAGE_ARTIFACT.test(next.text) &&
		!/[.,;:]$/.test(next.text)
	);
}

/** Two heading lines join into one name when no paragraph gap separates them. */
function adjacent(previous: Line, next: Line): boolean {
	return previous.page === next.page && previous.baseline - next.baseline <= PARAGRAPH_GAP_FACTOR * next.height;
}

/** Joins a Topic's content lines into paragraphs, breaking on large gaps and page changes. */
function joinParagraphs(lines: Line[]): string {
	let text = '';
	let previous: Line | null = null;
	for (const line of lines) {
		if (previous) {
			const gap = previous.baseline - line.baseline;
			const newParagraph = previous.page !== line.page || gap > PARAGRAPH_GAP_FACTOR * line.height;
			text += newParagraph ? '\n\n' : ' ';
		}
		text += line.text;
		previous = line;
	}
	return text.trim();
}
