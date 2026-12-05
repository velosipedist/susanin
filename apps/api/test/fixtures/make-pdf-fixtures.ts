/**
 * Dev-only generator for the forged Brief PDF fixtures the Extraction tests
 * run against. Every name and fact here is invented; none of it is verified
 * Tour material. The real, copyrighted Brief/Syllabus PDFs stay gitignored;
 * the user-cleared test samples are committed beside these forged fixtures.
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
/** Continuation lines sit this close below the previous line so the parser joins them. */
const CONTINUATION_GAP = 2;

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

function topic(text: string, gapBefore = PARAGRAPH_GAP, size = BODY_SIZE): Line {
	return { text, size, underline: true, gapBefore };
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

/** A Section with prose but no underlined heading: emitted empty with a warning. */
function briefNoTopics(): Line[] {
	return [
		{ text: 'Example Tour Brief', size: 18, gapBefore: 0 },
		prose('An invented introduction before the first Section.'),
		heading('Section 3 – Quiet Stretch'),
		prose('This prose carries no underlined heading anywhere.'),
		prose('The Section must be emitted empty with a warning.', PARAGRAPH_GAP),
	];
}

/** Table-of-contents decoys: dotted leaders plus a trailing page number never become Sections. */
function briefToc(): Line[] {
	return [
		{ text: 'Example Tour Brief', size: 18, gapBefore: 0 },
		heading('Contents'),
		prose('Section 1 – Example Waterfront .......... 3'),
		prose('Section 2 – Sample Old Town … 7'),
		heading('Section 1 – Example Waterfront'),
		topic('Sample Ferry Pier'),
		prose('A fictional pier where the example ferry docks.'),
	];
}

/** A Section name wrapped across two heading-size lines joins into one name. */
function briefWrappedSection(): Line[] {
	return [
		heading('Section 23 – A Very Long Section Name That'),
		{ text: 'Wraps Onto a Second Line', size: HEADING_SIZE, gapBefore: CONTINUATION_GAP },
		topic('Made-up Landmark'),
		prose('A fictional landmark under the long section name.'),
	];
}

/** Underlined front and back matter headings never become Topics. */
function briefBackMatter(): Line[] {
	return [
		topic('Introduction'),
		prose('Invented front matter that must never become a Topic.'),
		heading('Section 4 – Example Headland'),
		topic('Fictional Lighthouse'),
		prose('A pretend lighthouse on the example headland.'),
		topic('Appendix'),
		prose('Invented back matter that must never become a Topic.'),
	];
}

/** Underlined lines outside the 3–90 character bounds are rejected as Topics. */
function briefTopicBounds(): Line[] {
	return [
		heading('Section 6 – Example Bounds'),
		topic('AB'),
		topic(
			'This underlined line is deliberately longer than the ninety character cap so it is rejected',
			PARAGRAPH_GAP,
			8
		),
		topic('Valid Heading'),
		prose('Only the valid heading becomes a Topic.'),
	];
}

/** A repeated Section number reuses the stored Section instead of duplicating it. */
function briefDuplicateSection(): Line[] {
	return [
		heading('Section 5 – First Name'),
		topic('Sample Pier'),
		prose('A fictional pier.'),
		heading('Section 5 – Refreshed Name'),
		topic('Sample Tower'),
		prose('A fictional tower.'),
	];
}

/** Two adjacent underlined lines join into one Topic name. */
function briefMultilineTopic(): Line[] {
	return [
		heading('Section 7 – Example Junction'),
		topic('A Long Underlined Topic Heading That'),
		topic('Continues On The Next Line', CONTINUATION_GAP),
		prose('One Topic with a joined name, not two.'),
	];
}

/** Prose only, no Section heading anywhere: front matter is never content. */
function briefNoSections(): Line[] {
	return [
		{ text: 'Example Tour Brief', size: 18, gapBefore: 0 },
		prose('An invented introduction with no Section heading anywhere.'),
		prose('Front matter alone must leave the output empty with a warning.', PARAGRAPH_GAP),
	];
}

/** A Section numbered beyond the old 25-Section cap, still inside the generic bound. */
function briefBeyondTwentyFive(): Line[] {
	return [
		heading('Section 101 – Example Centenary'),
		topic('Beyond-Bound Landmark'),
		prose('A fictional landmark under a Section number above the old cap.'),
	];
}

/** Exactly `count` compact Section headings and no Topics, for group-split tests. */
function briefCompactSections(count: number): Line[] {
	return Array.from({ length: count }, (_, index) => ({
		text: `Section ${index + 1} – Example Section ${index + 1}`,
		size: HEADING_SIZE,
		gapBefore: index === 0 ? 0 : 8,
	}));
}

/** A positioned text fragment on a forged Syllabus table page. */
type SyllabusCell = { text: string; x: number; y: number };

const SYLLABUS_PAGE_WIDTH = 842;
const SYLLABUS_PAGE_HEIGHT = 595;
const SYLLABUS_SIZE = 10;
/** Vertical column rulings: No. | Route | Duration | left | supplementary | right. */
const SYLLABUS_RULINGS = [30, 70, 140, 220, 450, 610, 815];

/**
 * Draws a one-page Syllabus table: thin filled vertical rulings give the column
 * boundaries, and each cell is a positioned text fragment. Numbered items draw
 * their arabic marker and name as separate fragments, exactly as the real table
 * does, so the parser pairs them by baseline.
 */
async function drawSyllabusPage(cells: SyllabusCell[]): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const page = doc.addPage([SYLLABUS_PAGE_WIDTH, SYLLABUS_PAGE_HEIGHT]);
	for (const x of SYLLABUS_RULINGS) {
		page.drawRectangle({ x, y: 40, width: 0.4, height: 520, color: rgb(0, 0, 0) });
	}
	for (const cell of cells) {
		page.drawText(cell.text, { x: cell.x, y: cell.y, size: SYLLABUS_SIZE, font, color: rgb(0, 0, 0) });
	}
	return doc.save();
}

/** The Syllabus table's header row, shared by every forged Syllabus fixture. */
function syllabusHeaderCells(): SyllabusCell[] {
	return [
		{ text: 'No.', x: 40, y: 555 },
		{ text: 'Passengers’ left', x: 280, y: 555 },
		{ text: 'Supplementary information', x: 460, y: 555 },
		{ text: 'Passengers’ right', x: 660, y: 555 },
	];
}

/**
 * A forged Syllabus whose numbered items match the forged Brief's three Topics
 * after normalisation (lowercase, a plural, a hyphen), one per commentary column
 * so left/supplementary/right assignment is all proven. Roman sub-bullets, a
 * digit-leading continuation line and a dash item are present but must be excluded.
 */
function syllabusForgedCells(): SyllabusCell[] {
	return [
		...syllabusHeaderCells(),
		// Section 1: a left item (lowercase) and a supplementary item (plural).
		{ text: '1', x: 40, y: 500 },
		{ text: '1.', x: 226, y: 500 },
		{ text: 'sample ferry pier', x: 244, y: 500 },
		{ text: '1.', x: 456, y: 500 },
		{ text: 'Fictional Clock Towers', x: 474, y: 500 },
		// Excluded: a roman sub-bullet, a digit-leading continuation, a dash item.
		{ text: 'I.', x: 234, y: 480 },
		{ text: 'A sub-bullet excluded', x: 252, y: 480 },
		{ text: '10 continuation starting with a digit', x: 474, y: 480 },
		{ text: '- Self-introduction', x: 226, y: 460 },
		// Section 2: a right item (hyphenated).
		{ text: '2', x: 40, y: 400 },
		{ text: '1.', x: 616, y: 400 },
		{ text: 'Made-up Market', x: 634, y: 400 },
	];
}

/** A Syllabus row numbered beyond the old 25-Section cap, still inside the generic bound. */
function syllabusBeyondTwentyFiveCells(): SyllabusCell[] {
	return [
		...syllabusHeaderCells(),
		{ text: '101', x: 40, y: 500 },
		{ text: '1.', x: 226, y: 500 },
		{ text: 'Beyond-Bound Landmark', x: 244, y: 500 },
	];
}

async function main(): Promise<void> {
	mkdirSync(OUT_DIR, { recursive: true });
	const fixtures: Array<[string, Line[]]> = [
		['brief-sample.pdf', briefSample()],
		['brief-no-topics.pdf', briefNoTopics()],
		['brief-toc.pdf', briefToc()],
		['brief-wrapped-section.pdf', briefWrappedSection()],
		['brief-back-matter.pdf', briefBackMatter()],
		['brief-topic-bounds.pdf', briefTopicBounds()],
		['brief-duplicate-section.pdf', briefDuplicateSection()],
		['brief-multiline-topic.pdf', briefMultilineTopic()],
		['brief-no-sections.pdf', briefNoSections()],
		['brief-beyond-25.pdf', briefBeyondTwentyFive()],
		['brief-3-sections.pdf', briefCompactSections(3)],
		['brief-23-sections.pdf', briefCompactSections(23)],
		['brief-25-sections.pdf', briefCompactSections(25)],
	];
	for (const [name, lines] of fixtures) {
		const bytes = await drawPage(lines);
		writeFileSync(join(OUT_DIR, name), bytes);
		console.log(`Wrote ${join(OUT_DIR, name)}`);
	}
	const syllabi: Array<[string, SyllabusCell[]]> = [
		['syllabus-forged.pdf', syllabusForgedCells()],
		['syllabus-beyond-25.pdf', syllabusBeyondTwentyFiveCells()]
	];
	for (const [name, cells] of syllabi) {
		const bytes = await drawSyllabusPage(cells);
		writeFileSync(join(OUT_DIR, name), bytes);
		console.log(`Wrote ${join(OUT_DIR, name)}`);
	}
}

void main();
