/**
 * Dev-only generator for the forged Brief PDF fixtures the Extraction tests
 * run against. Every name and fact here is invented; none of it is verified
 * Tour material. The real, copyrighted Brief/Syllabus PDFs stay gitignored.
 *
 * Run from the repo root:
 *   node --import tsx apps/api/test/fixtures/make-pdf-fixtures.ts
 *
 * The generated PDFs are committed beside this script (the gitignore negation
 * re-includes PDFs under test/fixtures only). pdf-lib is a dev dependency.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'pdf');

/** A text line with its baseline; an underline is a thin filled rectangle. */
type Line = { text: string; size: number; underline?: boolean; gapBefore?: number };

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 56;
const BODY_SIZE = 11;
const HEADING_SIZE = 13;
const LINE_GAP = 16;
const PARAGRAPH_GAP = 26;

/**
 * Draws lines top-to-bottom, wrapping prose to the page width. Underlined
 * lines get a thin filled rectangle just below the baseline, exactly as the
 * Brief's real headings do. Returns the bytes of a one-page PDF.
 */
async function drawPage(lines: Line[]): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const bold = await doc.embedFont(StandardFonts.HelveticaBold);
	const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
	let y = PAGE_HEIGHT - MARGIN;

	for (const line of lines) {
		y -= line.gapBefore ?? LINE_GAP;
		const useFont = line.underline || line.size > BODY_SIZE ? bold : font;
		for (const segment of wrap(line.text, useFont, line.size, PAGE_WIDTH - MARGIN * 2)) {
			page.drawText(segment, { x: MARGIN, y, size: line.size, font: useFont, color: rgb(0, 0, 0) });
			if (line.underline) {
				const width = useFont.widthOfTextAtSize(segment, line.size);
				page.drawRectangle({ x: MARGIN, y: y - 2.5, width, height: 1, color: rgb(0, 0, 0) });
			}
			y -= line.size * 1.35;
		}
	}

	return doc.save();
}

/** Greedy word wrap so prose lines stay inside the margins. */
function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
	const words = text.split(' ');
	const lines: string[] = [];
	let current = '';
	for (const word of words) {
		const candidate = current ? `${current} ${word}` : word;
		if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !current) {
			current = candidate;
		} else {
			lines.push(current);
			current = word;
		}
	}
	if (current) lines.push(current);
	return lines;
}

function heading(text: string): Line {
	return { text, size: HEADING_SIZE, gapBefore: PARAGRAPH_GAP };
}

function topic(text: string): Line {
	return { text, size: BODY_SIZE, underline: true, gapBefore: PARAGRAPH_GAP };
}

function prose(text: string, gapBefore = LINE_GAP): Line {
	return { text, size: BODY_SIZE, gapBefore };
}

/** The happy-path Brief: front matter, two Sections, three underlined Topics, back matter. */
function briefSample(): Line[] {
	return [
		{ text: 'Example Tour Brief', size: 18, gapBefore: 0 },
		prose('An invented introduction that sits before the first Section and must be ignored.'),
		heading('Section 1 – Example Waterfront'),
		topic('Sample Ferry Pier'),
		prose('A fictional pier where the example ferry docks.'),
		prose('Built in the invented year 1901.', PARAGRAPH_GAP),
		topic('Fictional Clock Tower'),
		prose('At the eastern edge of the example waterfront.'),
		heading('Section 2 – Sample Old Town'),
		topic('Made-up Market'),
		prose('A pretend market square in the old town.'),
		heading('Appendix'),
		prose('Invented back matter that must never become a Topic.'),
	];
}

async function main(): Promise<void> {
	mkdirSync(OUT_DIR, { recursive: true });
	const fixtures: Array<[string, Line[]]> = [['brief-sample.pdf', briefSample()]];
	for (const [name, lines] of fixtures) {
		const bytes = await drawPage(lines);
		writeFileSync(join(OUT_DIR, name), bytes);
		console.log(`Wrote ${join(OUT_DIR, name)}`);
	}
}

void main();
