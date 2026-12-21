import { describe, expect, it } from 'vitest';
import { ContentFormatError, parseContent } from '../src/content';

const parse = (body: string) => parseContent(`sections:\n${body}`);

describe('the Content-file schema', () => {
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
});
