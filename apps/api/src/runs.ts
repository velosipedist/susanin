import { and, eq } from 'drizzle-orm';
import {
	buildRun,
	buildSectionRun,
	gradeableFields,
	isFieldKey,
	isSide,
	selectedSectionNumbers,
	verdictsMatchCard,
	type CardFieldInput,
	type FieldKey,
	type Run,
	type RunSectionInput,
	type SectionRun,
	type TopicInput,
	type TourRunKind,
	type Verdicts
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { fieldStates, milestoneFields, milestones, sections, topics } from './db/schema';
import { writeMilestoneFieldStates } from './store/field-states';

type TopicFieldRow = {
	key: string | null;
	text: string | null;
	notApplicable: boolean | null;
};

type TopicRow = TopicFieldRow & {
	topicId: number | null;
	position: number | null;
	name: string | null;
	side: string | null;
};

/** The joined columns shared by a section's route and a whole-Tour run. */
const topicFieldColumns = {
	topicId: topics.id,
	position: topics.position,
	name: topics.name,
	side: topics.side,
	key: milestoneFields.key,
	text: milestoneFields.text,
	notApplicable: milestoneFields.notApplicable
};

/** Maps a joined topic-field row to a card field, or null when the join found none. */
function toCardFieldInput(row: TopicFieldRow): CardFieldInput | null {
	if (!isFieldKey(row.key)) return null;

	return {
		key: row.key,
		text: row.text ?? '',
		notApplicable: row.notApplicable ?? false
	};
}

/** Adds one joined row's field to its topic, creating the topic on first sight. */
function addTopicFieldRow(byTopic: Map<number, TopicInput>, row: TopicRow): void {
	if (row.topicId === null) return;

	let topic = byTopic.get(row.topicId);
	if (!topic) {
		topic = {
			id: row.topicId,
			position: row.position ?? 0,
			name: row.name ?? '',
			side: isSide(row.side) ? row.side : null,
			fields: []
		};
		byTopic.set(row.topicId, topic);
	}

	const field = toCardFieldInput(row);
	if (field && !topic.fields.some((existing) => existing.key === field.key)) {
		topic.fields.push(field);
	}
}

/** Reads one section's route and drops every topic that has no gradeable field. */
export function loadSectionRun(
	db: SusaninDatabase,
	tourId: number,
	sectionNumber: number
): SectionRun | undefined {
	const section = db
		.select({ number: sections.number, name: sections.name })
		.from(sections)
		.where(and(eq(sections.tourId, tourId), eq(sections.number, sectionNumber)))
		.get();
	if (!section) return undefined;

	const rows = db
		.select(topicFieldColumns)
		.from(topics)
		.leftJoin(milestones, eq(milestones.topicId, topics.id))
		.leftJoin(milestoneFields, eq(milestoneFields.milestoneId, milestones.id))
		.where(and(eq(topics.tourId, tourId), eq(topics.sectionNumber, sectionNumber)))
		.orderBy(topics.position, milestones.position)
		.all();

	const byTopic = new Map<number, TopicInput>();
	for (const row of rows) addTopicFieldRow(byTopic, row);

	return buildSectionRun(section, [...byTopic.values()]);
}

type SectionAccumulator = {
	section: { number: number; name: string };
	topics: Map<number, TopicInput>;
};

/**
 * Reads every section in one Tour, then flattens the selected ones into
 * one run. Learn new takes every section; Repeat takes only sections where the
 * account still has an Unlearned field. Empty and not-applicable fields never
 * count as gaps.
 */
export function loadTourRun(
	db: SusaninDatabase,
	input: { accountId: number; tourId: number; kind: TourRunKind }
): Run {
	const rows = db
		.select({
			sectionNumber: sections.number,
			sectionName: sections.name,
			...topicFieldColumns
		})
		.from(sections)
		.leftJoin(
			topics,
			and(eq(topics.tourId, sections.tourId), eq(topics.sectionNumber, sections.number))
		)
		.leftJoin(milestones, eq(milestones.topicId, topics.id))
		.leftJoin(milestoneFields, eq(milestoneFields.milestoneId, milestones.id))
		.where(eq(sections.tourId, input.tourId))
		.orderBy(sections.number, topics.position, milestones.position)
		.all();

	const bySection = new Map<number, SectionAccumulator>();

	for (const row of rows) {
		let accumulator = bySection.get(row.sectionNumber);
		if (!accumulator) {
			accumulator = {
				section: { number: row.sectionNumber, name: row.sectionName },
				topics: new Map()
			};
			bySection.set(row.sectionNumber, accumulator);
		}

		addTopicFieldRow(accumulator.topics, row);
	}

	const unlearnedByTopic = loadUnlearnedFields(db, input.accountId, input.tourId);

	const accumulators = [...bySection.values()];
	const summaries = accumulators.map((accumulator) => ({
		number: accumulator.section.number,
		unlearned: countUnlearned(accumulator, unlearnedByTopic)
	}));

	const selected = new Set(selectedSectionNumbers(input.kind, summaries));
	const runSections: RunSectionInput[] = accumulators
		.filter((accumulator) => selected.has(accumulator.section.number))
		.map((accumulator) => ({
			section: accumulator.section,
			topics: [...accumulator.topics.values()]
		}));

	return buildRun(input.kind, runSections);
}

/** Unlearned verdicts for one account in one Tour, grouped by topic. */
function loadUnlearnedFields(
	db: SusaninDatabase,
	accountId: number,
	tourId: number
): Map<number, Set<FieldKey>> {
	const rows = db
		.select({ topicId: milestones.topicId, fieldKey: fieldStates.fieldKey })
		.from(fieldStates)
		.innerJoin(milestones, eq(milestones.id, fieldStates.milestoneId))
		.innerJoin(topics, eq(topics.id, milestones.topicId))
		.where(
			and(
				eq(fieldStates.accountId, accountId),
				eq(fieldStates.value, 'unlearned'),
				eq(topics.tourId, tourId)
			)
		)
		.all();

	const byTopic = new Map<number, Set<FieldKey>>();
	for (const row of rows) {
		if (!isFieldKey(row.fieldKey)) continue;

		let keys = byTopic.get(row.topicId);
		if (!keys) {
			keys = new Set();
			byTopic.set(row.topicId, keys);
		}
		keys.add(row.fieldKey);
	}

	return byTopic;
}

/** Counts unlearned verdicts that sit on authored, applicable fields only. */
function countUnlearned(
	section: SectionAccumulator,
	unlearnedByTopic: Map<number, Set<FieldKey>>
): number {
	let count = 0;

	for (const topic of section.topics.values()) {
		const keys = unlearnedByTopic.get(topic.id);
		if (!keys) continue;

		for (const field of gradeableFields(topic.fields)) {
			if (keys.has(field.key)) count += 1;
		}
	}

	return count;
}

export type GradeTopicResult =
	| { status: 'ok' }
	| { status: 'not-found' }
	| { status: 'no-fields' }
	| { status: 'incomplete' };

/**
 * Writes a whole topic's verdicts or nothing. A partial card, an unknown field
 * or a field that is empty or not applicable is refused before any write.
 */
export function gradeTopic(
	db: SusaninDatabase,
	input: {
		accountId: number;
		tourId: number;
		topicId: number;
		gradedAt: number;
		verdicts: Verdicts;
	}
): GradeTopicResult {
	const topic = db
		.select({ id: topics.id })
		.from(topics)
		.where(and(eq(topics.id, input.topicId), eq(topics.tourId, input.tourId)))
		.get();
	if (!topic) return { status: 'not-found' };

	const milestone = db
		.select({ id: milestones.id })
		.from(milestones)
		.where(eq(milestones.topicId, input.topicId))
		.orderBy(milestones.position)
		.limit(1)
		.get();
	if (!milestone) return { status: 'no-fields' };

	const fieldRows = db
		.select({
			key: milestoneFields.key,
			text: milestoneFields.text,
			notApplicable: milestoneFields.notApplicable
		})
		.from(milestoneFields)
		.where(eq(milestoneFields.milestoneId, milestone.id))
		.all();

	const fields = gradeableFields(
		fieldRows
			.map(toCardFieldInput)
			.filter((field): field is CardFieldInput => field !== null)
	);

	if (fields.length === 0) return { status: 'no-fields' };
	if (!verdictsMatchCard(fields, input.verdicts)) return { status: 'incomplete' };

	writeMilestoneFieldStates(db, {
		accountId: input.accountId,
		milestoneId: milestone.id,
		gradedAt: input.gradedAt,
		states: input.verdicts
	});

	return { status: 'ok' };
}
