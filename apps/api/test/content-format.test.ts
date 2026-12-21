import { describe, expect, it } from 'vitest';
import {
	ContentFormatError,
	parseContent,
	parseLegacyContent
} from '../src/content';

const HEADER = 'tour_alias: HARTCO-2026\nname: HARTCO-2026\n';
const parse = (body: string) => parseContent(`${HEADER}sections:\n${body}`);

describe('the Content-file schema', () => {
	it('accepts top-level tour_alias and name and returns the trimmed header', () => {
		const content = parseContent(
			[
				'tour_alias: Hartco-2026',
				'name:  Hong Kong Tour  ',
				'sections: []',
				''
			].join('\n')
		);

		expect(content.tour_alias).toBe('Hartco-2026');
		expect(content.name).toBe('Hong Kong Tour');
		expect(content.sections).toEqual([]);
	});

	it('requires both tour_alias and name and rejects unknown top-level keys', () => {
		expect(() => parseContent('name: Tour\nsections: []\n')).toThrow(ContentFormatError);
		expect(() => parseContent('tour_alias: HARTCO-2026\nsections: []\n')).toThrow(
			ContentFormatError
		);
		expect(() => parseContent('sections: []\n')).toThrow(ContentFormatError);
		expect(() =>
			parseContent(`${HEADER}extra: value\nsections: []\n`)
		).toThrow(ContentFormatError);
	});

	it('validates the Tour Alias case-sensitively with the documented rules', () => {
		const valid = [
			'HARTCO-2026',
			'hartco-2026',
			'A1',
			'a-b-c',
			'A'.repeat(64)
		];
		for (const alias of valid) {
			const content = parseContent(`tour_alias: ${alias}\nname: Tour\nsections: []\n`);
			expect(content.tour_alias).toBe(alias);
		}

		const invalid = [
			'A',
			'A'.repeat(65),
			'-abc',
			'abc-',
			'a--b',
			'a b',
			'a_b',
			'a.b',
			'café',
			''
		];
		for (const alias of invalid) {
			expect(
				() => parseContent(`tour_alias: ${JSON.stringify(alias)}\nname: Tour\nsections: []\n`),
				JSON.stringify(alias)
			).toThrow(/tour_alias/);
		}
	});

	it('validates the Tour display name as trimmed non-empty at most 200 characters', () => {
		for (const name of ['', '   ', 'x'.repeat(201)]) {
			expect(
				() =>
					parseContent(
						`tour_alias: HARTCO-2026\nname: ${JSON.stringify(name)}\nsections: []\n`
					),
				JSON.stringify(name)
			).toThrow(ContentFormatError);
		}
		expect(
			parseContent(`tour_alias: HARTCO-2026\nname: ${'x'.repeat(200)}\nsections: []\n`).name
		).toHaveLength(200);
	});

	it('accepts an omitted, empty and null field as unwritten and applicable', () => {
		const content = parse(
			[
				'  - number: 1',
				'    name: Sparse Section',
				'    topics:',
				'      - name: Sparse Topic',
				'        fields:',
				'          what:',
				'            text: The only authored fact.',
				'          when: null',
				'          where: {}',
				''
			].join('\n')
		);

		const fields = content.sections[0].topics[0].fields;
		expect(fields.what).toEqual({ text: 'The only authored fact.', notApplicable: false });
		expect(fields.when).toEqual({ text: '', notApplicable: false });
		expect(fields.where).toEqual({ text: '', notApplicable: false });
	});

	it('refuses a legacy group key on a Section', () => {
		for (const value of ['A', 'null']) {
			expect(() =>
				parse(['  - number: 1', '    name: One', `    group: ${value}`, ''].join('\n'))
			).toThrow(/group/);
		}
	});

	it('refuses invalid sides, field keys and notApplicable values', () => {
		expect(() =>
			parse(['  - number: 1', '    name: One', '    topics:', '      - name: T', '        side: north', ''].join('\n'))
		).toThrow(ContentFormatError);
		expect(() =>
			parse(['  - number: 1', '    name: One', '    topics:', '      - name: T', '        fields:', '          whatt:', '            text: Typo', ''].join('\n'))
		).toThrow(ContentFormatError);
		expect(() =>
			parse(['  - number: 1', '    name: One', '    topics:', '      - name: T', '        fields:', '          why:', '            notApplicable: yes', ''].join('\n'))
		).toThrow(ContentFormatError);
	});

	it('refuses an out-of-range, non-integer or duplicate Section number', () => {
		for (const number of ['0', '-1', '2.5', '1000']) {
			expect(() => parse([`  - number: ${number}`, '    name: One', ''].join('\n'))).toThrow(
				ContentFormatError
			);
		}
		expect(() =>
			parse(['  - number: 1', '    name: One', '  - number: 1', '    name: Duplicate', ''].join('\n'))
		).toThrow(/duplicate section number/);
	});

	it('refuses a topic without a name and broken YAML', () => {
		expect(() => parse(['  - number: 1', '    name: One', '    topics:', '      - fields: {}', ''].join('\n'))).toThrow(
			ContentFormatError
		);
		expect(() => parseContent('sections: [')).toThrow(/YAML syntax error/);
	});

	it('legacy parsing defaults a missing header to HARTCO-2026 and drops group keys', () => {
		const content = parseLegacyContent(
			[
				'sections:',
				'  - number: 1',
				'    name: One',
				'    group: A',
				'    topics: []',
				''
			].join('\n')
		);

		expect(content.tour_alias).toBe('HARTCO-2026');
		expect(content.name).toBe('HARTCO-2026');
		expect(content.sections).toEqual([{ number: 1, name: 'One', topics: [] }]);
	});

	it('legacy parsing keeps a present header strict and rejects other unknown keys', () => {
		expect(() =>
			parseLegacyContent('tour_alias: bad--alias\nname: Tour\nsections: []\n')
		).toThrow(ContentFormatError);
		expect(() =>
			parseLegacyContent('tour_alias: HARTCO-2026\nname: Tour\nextra: value\nsections: []\n')
		).toThrow(ContentFormatError);
	});
});
