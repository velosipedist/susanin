import { describe, expect, it } from 'vitest';
import { MAX_SECTION_NUMBER, parseSectionNumber } from '../src/import/content';

describe('the shared Section-number parser', () => {
	it('accepts integers from 1 through the generic bound', () => {
		expect(parseSectionNumber('1')).toBe(1);
		expect(parseSectionNumber(' 101 ')).toBe(101);
		expect(parseSectionNumber(String(MAX_SECTION_NUMBER))).toBe(MAX_SECTION_NUMBER);
	});

	it('rejects zero, negatives, fractions, non-digits and numbers above the bound', () => {
		const invalid = ['0', '-1', '1.5', '1e3', 'section 1', '', String(MAX_SECTION_NUMBER + 1)];
		for (const token of invalid) {
			expect(parseSectionNumber(token)).toBeNull();
		}
	});
});
