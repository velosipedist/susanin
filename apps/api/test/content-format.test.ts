import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { ContentFormatError, parseContent } from '../src/content';
import { contentReport, formatContentReport } from '../src/content-report';

const HEADER = 'tour_alias: HARTCO-2026\nname: HARTCO-2026\n';
const parse = (body: string) => parseContent(`${HEADER}sections:\n${body}`);

const EMPTY_FIELDS = {
	what: {},
	when: {},
	where: {},
	why: {},
	who: {},
	how: {}
};

function fields(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return { ...EMPTY_FIELDS, ...overrides };
}

function milestone(
	name = 'Overview',
	fieldOverrides: Record<string, unknown> = {}
): Record<string, unknown> {
	return { name, fields: fields(fieldOverrides) };
}

function topic(
	name: string,
	input: {
		side?: string | null;
		milestones?: unknown[];
		fields?: Record<string, unknown>;
		extra?: Record<string, unknown>;
	} = {}
): Record<string, unknown> {
	const result: Record<string, unknown> = {
		name,
		milestones: input.milestones ?? [milestone('Overview', input.fields)]
	};
	if (input.side !== undefined) result.side = input.side;
	return { ...result, ...input.extra };
}

function docWithTopics(topics: unknown[]): string {
	return stringify({
		tour_alias: 'HARTCO-2026',
		name: 'HARTCO-2026',
		sections: [{ number: 1, name: 'One', topics }]
	});
}

function validationMessage(text: string): string {
	try {
		parseContent(text);
	} catch (error) {
		if (error instanceof ContentFormatError) return error.message;
		throw error;
	}
	throw new Error('Expected validation to fail.');
}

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

	it('requires both tour_alias and name and tolerates superset top-level keys', () => {
		expect(() => parseContent('name: Tour\nsections: []\n')).toThrow(ContentFormatError);
		expect(() => parseContent('tour_alias: HARTCO-2026\nsections: []\n')).toThrow(
			ContentFormatError
		);
		expect(() => parseContent('sections: []\n')).toThrow(ContentFormatError);
		expect(parseContent(`${HEADER}extra: value\nsections: []\n`)).toEqual({
			tour_alias: 'HARTCO-2026',
			name: 'HARTCO-2026',
			sections: []
		});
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

	it('requires a non-empty milestones list under every Topic', () => {
		expect(
			validationMessage(docWithTopics([{ name: 'No Milestones' }]))
		).toContain('sections.0.topics.0.milestones');
		expect(
			validationMessage(docWithTopics([{ name: 'Empty', milestones: [] }]))
		).toContain('sections.0.topics.0.milestones');
		expect(
			validationMessage(docWithTopics([{ name: 'Null', milestones: null }]))
		).toContain('sections.0.topics.0.milestones');
	});

	it('requires a trimmed non-empty Milestone name of at most 200 characters and fields', () => {
		const trimmed = parseContent(
			docWithTopics([topic('T', { milestones: [{ name: '  Creation  ', fields: fields() }] })])
		);
		expect(trimmed.sections[0].topics[0].milestones[0].name).toBe('Creation');

		for (const name of ['', '   ', 'x'.repeat(201)]) {
			expect(
				() =>
					parseContent(
						docWithTopics([
							topic('T', { milestones: [{ name, fields: fields() }] })
						])
					),
				JSON.stringify(name)
			).toThrow(ContentFormatError);
		}

		const missingName = validationMessage(
			docWithTopics([topic('T', { milestones: [{ fields: fields() }] })])
		);
		expect(missingName).toContain('sections.0.topics.0.milestones.0.name');

		const missingFields = validationMessage(
			docWithTopics([topic('T', { milestones: [{ name: 'Period' }] })])
		);
		expect(missingFields).toContain('sections.0.topics.0.milestones.0.fields');
	});

	it('requires all six explicit Field keys under every Milestone', () => {
		const content = parseContent(
			docWithTopics([
				topic('T', {
					milestones: [
						milestone('First', { what: { text: 'One fact.' } }),
						milestone('Second', { how: {} })
					]
				})
			])
		);
		expect(content.sections[0].topics[0].milestones).toHaveLength(2);
		expect(content.sections[0].topics[0].milestones[0].fields.what).toEqual({
			text: 'One fact.',
			notApplicable: false
		});
		expect(content.sections[0].topics[0].milestones[1].fields.how).toEqual({
			text: '',
			notApplicable: false
		});

		const missing = validationMessage(
			docWithTopics([
				topic('T', {
					milestones: [{ name: 'Partial', fields: { what: {}, when: {} } }]
				})
			])
		);
		for (const key of ['where', 'why', 'who', 'how']) {
			expect(missing).toContain(`sections.0.topics.0.milestones.0.fields.${key}`);
		}
		expect(missing).not.toContain('sections.0.topics.0.milestones.0.fields.what');
	});

	it('accepts null, empty mappings and empty text as unwritten and applicable Fields', () => {
		const content = parseContent(
			docWithTopics([
				topic('Sparse Topic', {
					fields: {
						what: { text: 'The only authored fact.' },
						when: null,
						where: {},
						why: { text: '' },
						who: { text: null },
						how: { notApplicable: false }
					}
				})
			])
		);

		const parsedFields = content.sections[0].topics[0].milestones[0].fields;
		expect(parsedFields.what).toEqual({ text: 'The only authored fact.', notApplicable: false });
		expect(parsedFields.when).toEqual({ text: '', notApplicable: false });
		expect(parsedFields.where).toEqual({ text: '', notApplicable: false });
		expect(parsedFields.why).toEqual({ text: '', notApplicable: false });
		expect(parsedFields.who).toEqual({ text: '', notApplicable: false });
		expect(parsedFields.how).toEqual({ text: '', notApplicable: false });
	});

	it('hides a Field only when notApplicable is explicitly true', () => {
		const content = parseContent(
			docWithTopics([
				topic('T', {
					fields: {
						what: { text: 'Visible fact.', notApplicable: false },
						when: { notApplicable: true },
						where: { text: 'Hidden with text.', notApplicable: true }
					}
				})
			])
		);
		const parsed = content.sections[0].topics[0].milestones[0].fields;
		expect(parsed.what.notApplicable).toBe(false);
		expect(parsed.when.notApplicable).toBe(true);
		expect(parsed.where.notApplicable).toBe(true);
	});

	it('tolerates and ignores superset keys at every object level, including inside fields', () => {
		const content = parseContent(
			stringify({
				tour_alias: 'HARTCO-2026',
				name: 'HARTCO-2026',
				source: { snapshot: 'research' },
				sections: [
					{
						number: 1,
						name: 'One',
						group: 'A',
						metadata: 'ignored',
						topics: [
							{
								name: 'Topic',
								side: 'left',
								fields: { what: { text: 'Ignored legacy block.' } },
								extra_topic: true,
								milestones: [
									{
										name: 'Milestone',
										extra_milestone: 'ignored',
										fields: {
											what: { text: 'Fact.', extra_entry: 1 },
											when: {},
											where: {},
											why: {},
											who: {},
											how: {},
											whatt: { text: 'Extra field key.' }
										}
									}
								]
							}
						]
					}
				]
			})
		);

		expect(content).toEqual({
			tour_alias: 'HARTCO-2026',
			name: 'HARTCO-2026',
			sections: [
				{
					number: 1,
					name: 'One',
					topics: [
						{
							name: 'Topic',
							side: 'left',
							milestones: [
								{
									name: 'Milestone',
									fields: {
										what: { text: 'Fact.', notApplicable: false },
										when: { text: '', notApplicable: false },
										where: { text: '', notApplicable: false },
										why: { text: '', notApplicable: false },
										who: { text: '', notApplicable: false },
										how: { text: '', notApplicable: false }
									}
								}
							]
						}
					]
				}
			]
		});
	});

	it('still reports a missing required Field key even when a misspelled superset key exists', () => {
		const message = validationMessage(
			docWithTopics([
				topic('T', {
					milestones: [
						{
							name: 'M',
							fields: {
								when: {},
								where: {},
								why: {},
								who: {},
								how: {},
								whatt: { text: 'Typo' }
							}
						}
					]
				})
			])
		);
		expect(message).toContain('sections.0.topics.0.milestones.0.fields.what');
		expect(message).not.toContain('whatt');
	});

	it('accepts optional Side values and refuses any other value', () => {
		for (const [side, expected] of [
			['left', 'left'],
			['supplementary', 'supplementary'],
			['right', 'right'],
			[null, null],
			[undefined, null]
		] as const) {
			const content = parseContent(docWithTopics([topic('T', { side })]));
			expect(content.sections[0].topics[0].side).toBe(expected);
		}

		expect(() =>
			parseContent(docWithTopics([topic('T', { side: 'north' })]))
		).toThrow(/side/);
	});

	it('refuses invalid notApplicable values and wrong Field entry types', () => {
		expect(() =>
			parseContent(
				docWithTopics([
					topic('T', {
						milestones: [
							{
								name: 'M',
								fields: fields({ why: { notApplicable: 'yes' } })
							}
						]
					})
				])
			)
		).toThrow(ContentFormatError);
		expect(() =>
			parseContent(
				docWithTopics([
					topic('T', {
						milestones: [
							{
								name: 'M',
								fields: fields({ why: { text: 42 } })
							}
						]
					})
				])
			)
		).toThrow(ContentFormatError);
		expect(() =>
			parseContent(
				docWithTopics([
					topic('T', {
						milestones: [{ name: 'M', fields: fields({ why: 'not an object' }) }]
					})
				])
			)
		).toThrow(ContentFormatError);
	});

	it('accepts Section numbers 1–999 and refuses out-of-range, non-integer or duplicate ones', () => {
		for (const number of [1, 999]) {
			expect(
				parse([`  - number: ${number}`, '    name: One', ''].join('\n')).sections[0].number
			).toBe(number);
		}
		for (const number of ['0', '-1', '2.5', '1000']) {
			expect(() => parse([`  - number: ${number}`, '    name: One', ''].join('\n'))).toThrow(
				ContentFormatError
			);
		}
		expect(() =>
			parse(
				['  - number: 1', '    name: One', '  - number: 1', '    name: Duplicate', ''].join(
					'\n'
				)
			)
		).toThrow(/sections\.1\.number: duplicate section number/);
	});

	it('reports every invalid path in one pass across Topics and Milestones', () => {
		const message = validationMessage(
			stringify({
				tour_alias: 'HARTCO-2026',
				name: 'HARTCO-2026',
				sections: [
					{
						number: 1,
						name: 'One',
						topics: [
							{
								name: 'First Topic',
								milestones: [
									{
										name: 'Complete',
										fields: fields()
									},
									{
										name: 'Missing How',
										fields: {
											what: {},
											when: {},
											where: {},
											why: {},
											who: {}
										}
									}
								]
							},
							{
								name: 'Second Topic',
								milestones: [
									{
										name: 'Missing What And Why',
										fields: { when: {}, where: {}, who: {}, how: {} }
									}
								]
							},
							{ name: 'No Milestones' }
						]
					},
					{ number: 1, name: 'Duplicate Section', topics: [] }
				]
			})
		);

		for (const path of [
			'sections.0.topics.0.milestones.1.fields.how',
			'sections.0.topics.1.milestones.0.fields.what',
			'sections.0.topics.1.milestones.0.fields.why',
			'sections.0.topics.2.milestones',
			'sections.1.number: duplicate section number'
		]) {
			expect(message, path).toContain(path);
		}
	});

	it('refuses a topic without a name and broken YAML', () => {
		expect(() =>
			parseContent(
				docWithTopics([{ milestones: [milestone('Overview')] }])
			)
		).toThrow(ContentFormatError);
		expect(() => parseContent('sections: [')).toThrow(/YAML syntax error/);
	});
});

describe('Content reports', () => {
	it('counts Sections, Topics, Milestones and Field states across every Milestone', () => {
		const content = parseContent(
			stringify({
				tour_alias: 'HARTCO-2026',
				name: 'HARTCO-2026',
				sections: [
					{
						number: 1,
						name: 'One',
						topics: [
							{
								name: 'First',
								milestones: [
									milestone('M1', {
										what: { text: 'Authored.' },
										when: { notApplicable: true },
										where: { text: '' }
									}),
									milestone('M2', { why: { text: 'Also authored.' } })
								]
							},
							topic('Second')
						]
					}
				]
			})
		);

		const report = contentReport(content);
		expect(report).toEqual({
			sectionCount: 1,
			topicCount: 2,
			milestoneCount: 3,
			authoredFieldCount: 2,
			notApplicableFieldCount: 1,
			unwrittenFieldCount: 15
		});
		expect(formatContentReport(report)).toBe(
			[
				'Persisted 1 sections, 2 topics and 3 milestones.',
				'Fields: 2 authored, 1 marked not applicable, 15 unwritten.'
			].join('\n')
		);
	});
});
