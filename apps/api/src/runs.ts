import { and, eq } from 'drizzle-orm';
import {
	buildRun,
	buildSectionRun,
	gradeableFields,
	isFieldKey,
	selectedSectionNumbers,
	verdictsMatchCard,
	type CardFieldInput,
	type FieldKey,
	type MilestoneInput,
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

type TopicMilestoneRow = {
	topicId: number | null;
	topicPosition: number | null;
	topicName: string | null;
	milestoneId: number | null;
	milestonePosition: number | null;
	milestoneName: string | null;
	key: string | null;
	text: string | null;
	notApplicable: boolean | null;
	state?: string | null;
};

type TopicAccumulator = {
	topic: TopicInput;
	milestonesById: Map<number, MilestoneInput>;
	verdicts: Record<number, Verdicts>;
};

/** The joined columns shared by a section's route and a whole-Tour run. */
const topicMilestoneColumns = {
	topicId: topics.id,
	topicPosition: topics.position,
	topicName: topics.name,
	milestoneId: milestones.id,
	milestonePosition: milestones.position,
	milestoneName: milestones.name,
	key: milestoneFields.key,
	text: milestoneFields.text,
	notApplicable: milestoneFields.notApplicable
};

/** Maps a joined field row to stored field input, or null when no field joined. */
function toCardFieldInput(
	row: Pick<TopicMilestoneRow, 'key' | 'text' | 'notApplicable'>
): CardFieldInput | null {
	if (!isFieldKey(row.key)) return null;

	return {
		key: row.key,
		text: row.text ?? '',
		notApplicable: row.notApplicable ?? false
	};
}

/**
 * Adds one joined row's field to its Topic and Milestone, creating each on
 * first sight. Milestone order is the query's position order.
 */
function addTopicMilestoneRow(
	byTopic: Map<number, TopicAccumulator>,
	row: TopicMilestoneRow
): void {
	if (row.topicId === null) return;

	let accumulator = byTopic.get(row.topicId);
	if (!accumulator) {
		accumulator = {
			topic: {
				id: row.topicId,
				position: row.topicPosition ?? 0,
				name: row.topicName ?? '',
				milestones: []
			},
			milestonesById: new Map(),
			verdicts: {}
		};
		byTopic.set(row.topicId, accumulator);
	}

	if (row.milestoneId === null) return;

	let milestone = accumulator.milestonesById.get(row.milestoneId);
	if (!milestone) {
		milestone = {
			id: row.milestoneId,
			position: row.milestonePosition ?? 0,
			name: row.milestoneName ?? '',
			fields: []
		};
		accumulator.milestonesById.set(row.milestoneId, milestone);
		accumulator.topic.milestones.push(milestone);
	}

	const field = toCardFieldInput(row);
	if (!field || milestone.fields.some((existing) => existing.key === field.key)) return;

	milestone.fields.push(field);

	if (row.state === 'learned' || row.state === 'unlearned') {
		const verdicts = accumulator.verdicts[row.milestoneId] ?? {};
		verdicts[field.key] = row.state;
		accumulator.verdicts[row.milestoneId] = verdicts;
	}
}

/**
 * Reads one section's route with the Account's Milestone verdicts and drops
 * Milestones with no gradeable field and Topics with no visible Milestone.
 */
export function loadSectionRun(
	db: SusaninDatabase,
	accountId: number,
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
		.select({ ...topicMilestoneColumns, state: fieldStates.value })
		.from(topics)
		.leftJoin(milestones, eq(milestones.topicId, topics.id))
		.leftJoin(milestoneFields, eq(milestoneFields.milestoneId, milestones.id))
		.leftJoin(
			fieldStates,
			and(
				eq(fieldStates.accountId, accountId),
				eq(fieldStates.milestoneId, milestones.id),
				eq(fieldStates.fieldKey, milestoneFields.key)
			)
		)
		.where(and(eq(topics.tourId, tourId), eq(topics.sectionNumber, sectionNumber)))
		.orderBy(topics.position, milestones.position)
		.all();

	const byTopic = new Map<number, TopicAccumulator>();
	for (const row of rows) addTopicMilestoneRow(byTopic, row);

	const verdictsByMilestone: Record<number, Verdicts> = {};
	for (const accumulator of byTopic.values()) {
		Object.assign(verdictsByMilestone, accumulator.verdicts);
	}

	return buildSectionRun(
		section,
		[...byTopic.values()].map((accumulator) => accumulator.topic),
		verdictsByMilestone
	);
}

type SectionAccumulator = {
	section: { number: number; name: string };
	topics: Map<number, TopicAccumulator>;
};

/**
 * Reads every section in one Tour, then flattens the selected ones into
 * one run. Learn new takes every section; Repeat takes only sections where the
 * account still has an Unlearned field on an authored, applicable Milestone
 * field. Empty and not-applicable fields never count as gaps.
 */
export function loadTourRun(
	db: SusaninDatabase,
	input: { accountId: number; tourId: number; kind: TourRunKind }
): Run {
	const rows = db
		.select({
			sectionNumber: sections.number,
			sectionName: sections.name,
			...topicMilestoneColumns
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

		addTopicMilestoneRow(accumulator.topics, row);
	}

	const unlearnedByMilestone = loadUnlearnedFields(db, input.accountId, input.tourId);

	const accumulators = [...bySection.values()];
	const summaries = accumulators.map((accumulator) => ({
		number: accumulator.section.number,
		unlearned: countUnlearned(accumulator, unlearnedByMilestone)
	}));

	const selected = new Set(selectedSectionNumbers(input.kind, summaries));
	const runSections: RunSectionInput[] = accumulators
		.filter((accumulator) => selected.has(accumulator.section.number))
		.map((accumulator) => ({
			section: accumulator.section,
			topics: [...accumulator.topics.values()].map((topic) => topic.topic)
		}));

	return buildRun(input.kind, runSections);
}

/** Unlearned verdicts for one Account in one Tour, grouped by Milestone. */
function loadUnlearnedFields(
	db: SusaninDatabase,
	accountId: number,
	tourId: number
): Map<number, Set<FieldKey>> {
	const rows = db
		.select({ milestoneId: fieldStates.milestoneId, fieldKey: fieldStates.fieldKey })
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

	const byMilestone = new Map<number, Set<FieldKey>>();
	for (const row of rows) {
		if (!isFieldKey(row.fieldKey)) continue;

		let keys = byMilestone.get(row.milestoneId);
		if (!keys) {
			keys = new Set();
			byMilestone.set(row.milestoneId, keys);
		}
		keys.add(row.fieldKey);
	}

	return byMilestone;
}

/** Counts unlearned verdicts that sit on authored, applicable Milestone fields only. */
function countUnlearned(
	section: SectionAccumulator,
	unlearnedByMilestone: Map<number, Set<FieldKey>>
): number {
	let count = 0;

	for (const accumulator of section.topics.values()) {
		for (const milestone of accumulator.topic.milestones) {
			const keys = unlearnedByMilestone.get(milestone.id);
			if (!keys) continue;

			for (const field of gradeableFields(milestone.fields)) {
				if (keys.has(field.key)) count += 1;
			}
		}
	}

	return count;
}

export type GradeMilestoneResult =
	| { status: 'ok' }
	| { status: 'not-found' }
	| { status: 'no-fields' }
	| { status: 'incomplete' };

/**
 * Writes a whole Milestone's verdicts or nothing. The Milestone must belong to
 * the named Tour; a partial card, an unknown field or a field that is empty or
 * not applicable is refused before any write.
 */
export function gradeMilestone(
	db: SusaninDatabase,
	input: {
		accountId: number;
		tourId: number;
		milestoneId: number;
		gradedAt: number;
		verdicts: Verdicts;
	}
): GradeMilestoneResult {
	const milestone = db
		.select({ id: milestones.id })
		.from(milestones)
		.innerJoin(topics, eq(topics.id, milestones.topicId))
		.where(and(eq(milestones.id, input.milestoneId), eq(topics.tourId, input.tourId)))
		.get();
	if (!milestone) return { status: 'not-found' };

	const fieldRows = db
		.select({
			key: milestoneFields.key,
			text: milestoneFields.text,
			notApplicable: milestoneFields.notApplicable
		})
		.from(milestoneFields)
		.where(eq(milestoneFields.milestoneId, input.milestoneId))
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
		milestoneId: input.milestoneId,
		gradedAt: input.gradedAt,
		states: input.verdicts
	});

	return { status: 'ok' };
}
