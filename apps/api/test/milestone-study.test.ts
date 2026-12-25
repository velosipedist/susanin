import { describe, expect, it } from 'vitest';
import {
	buildMilestoneCards,
	buildSectionRun,
	classifyMilestone,
	gradeMilestoneField,
	gradeableFields,
	leaveAction,
	milestoneStudyState,
	planTopicLeave,
	startTopicStudyState,
	switchTopicMilestone,
	toggleMilestoneReveal,
	verdictsMatchCard,
	type CardField,
	type MilestoneCard,
	type TopicCard,
	type TopicStudyState
} from '@susanin/shared';

function field(key: 'what' | 'when' | 'where' = 'what', text = 'Fact'): CardField {
	return { key, text };
}

function milestone(id: number, name: string, fields: CardField[]): MilestoneCard {
	return { id, position: id, name, fields };
}

function topicCard(milestones: MilestoneCard[]): TopicCard {
	return { id: 1, position: 1, name: 'Sample Topic', milestones };
}

describe('Milestone card building and progress', () => {
	it('keeps only authored, applicable fields in canonical order', () => {
		const fields = gradeableFields([
			{ key: 'how', text: 'By ferry', notApplicable: false },
			{ key: 'what', text: '  ', notApplicable: false },
			{ key: 'when', text: '1898', notApplicable: true },
			{ key: 'where', text: 'Central', notApplicable: false }
		]);

		expect(fields).toEqual([
			{ key: 'where', text: 'Central' },
			{ key: 'how', text: 'By ferry' }
		]);
	});

	it('orders visible Milestones by position and drops those with no gradeable field', () => {
		const cards = buildMilestoneCards([
			{ id: 2, position: 2, name: 'Empty', fields: [] },
			{
				id: 1,
				position: 1,
				name: 'Opening',
				fields: [{ key: 'what', text: 'A clock', notApplicable: false }]
			}
		]);

		expect(cards.map((card) => card.name)).toEqual(['Opening']);
	});

	it('orders Topics by position, drops empty Topics, and counts progress per Topic', () => {
		const run = buildSectionRun(
			{ number: 7, name: 'Test' },
			[
				{ id: 2, position: 2, name: 'Second', milestones: [] },
				{
					id: 1,
					position: 1,
					name: 'First',
					milestones: [
						{
							id: 11,
							position: 1,
							name: 'One',
							fields: [
								{ key: 'what', text: 'A clock', notApplicable: false },
								{ key: 'when', text: '1864', notApplicable: false }
							]
						},
						{
							id: 12,
							position: 2,
							name: 'Two',
							fields: [{ key: 'where', text: 'Central', notApplicable: false }]
						}
					]
				}
			],
			{
				11: { what: 'learned', when: 'unlearned' },
				12: { where: 'unlearned' }
			}
		);

		expect(run.topicCount).toBe(2);
		expect(run.cards.map((card) => card.name)).toEqual(['First']);
		expect(run.cards[0].milestones.map((item) => item.name)).toEqual(['One', 'Two']);
		expect(run.cards[0].progress).toEqual({ learned: 1, unlearned: 2, untouched: 0 });
	});
});

describe('Milestone classification and leave planning', () => {
	const fields = [field('what'), field('when')];

	it('classifies a Milestone as untouched, partial or complete', () => {
		expect(classifyMilestone(fields, {})).toBe('untouched');
		expect(classifyMilestone(fields, { what: 'learned' })).toBe('partial');
		expect(classifyMilestone(fields, { what: 'learned', when: 'unlearned' })).toBe(
			'complete'
		);
	});

	it('plans writes for complete Milestones and one confirmation for any partial', () => {
		const topic = topicCard([
			milestone(1, 'Complete', fields),
			milestone(2, 'Partial', fields),
			milestone(3, 'Untouched', fields)
		]);
		const state: TopicStudyState = {
			milestoneIndex: 0,
			milestones: {
				1: {
					verdicts: { what: 'learned', when: 'unlearned' },
					revealed: 'when'
				},
				2: {
					verdicts: { what: 'learned' },
					revealed: null
				},
				3: {
					verdicts: {},
					revealed: null
				}
			}
		};

		const plan = planTopicLeave(topic, state);

		expect(plan.needsConfirmation).toBe(true);
		expect(plan.partialMilestoneIds).toEqual([2]);
		expect(plan.untouchedMilestoneIds).toEqual([3]);
		expect(plan.writes).toEqual([
			{ milestoneId: 1, verdicts: { what: 'learned', when: 'unlearned' } }
		]);
		// Discard keeps the same complete writes and only drops the partial Milestone.
		expect(planTopicLeave(topic, state).writes).toEqual(plan.writes);
	});

	it('uses exactly the complete Milestone gradeable verdicts for writes', () => {
		const topic = topicCard([milestone(1, 'One', [field('what')])]);
		const plan = planTopicLeave(topic, {
			milestones: {
				1: {
					verdicts: { what: 'learned', when: 'learned' },
					revealed: null
				}
			}
		});

		expect(plan.needsConfirmation).toBe(false);
		expect(plan.writes).toEqual([{ milestoneId: 1, verdicts: { what: 'learned' } }]);
	});

	it('retains per-Milestone verdicts and reveals when switching pills', () => {
		const card = topicCard([
			milestone(1, 'Early Pier', [field('what'), field('when')]),
			milestone(2, 'Rebuild', [field('what'), field('where')])
		]);
		let state = startTopicStudyState(card);

		state = gradeMilestoneField(card, state, 'what', 'unlearned');
		state = gradeMilestoneField(card, state, 'when', 'learned');
		state = switchTopicMilestone(card, state, 1);
		state = gradeMilestoneField(card, state, 'where', 'unlearned');
		state = toggleMilestoneReveal(card, state, 'what');
		state = switchTopicMilestone(card, state, 0);

		expect(state.milestoneIndex).toBe(0);
		expect(milestoneStudyState(state, 1)).toEqual({
			verdicts: { what: 'unlearned', when: 'learned' },
			revealed: 'what'
		});
		expect(milestoneStudyState(state, 2)).toEqual({
			verdicts: { where: 'unlearned' },
			revealed: 'what'
		});

		state = switchTopicMilestone(card, state, 1);
		expect(state.milestoneIndex).toBe(1);
		expect(milestoneStudyState(state, 1).verdicts).toEqual({
			what: 'unlearned',
			when: 'learned'
		});
	});

	it('matches single-Milestone leave rules exactly', () => {
		const card = topicCard([milestone(1, 'Only', fields)]);
		const initial = startTopicStudyState(card);

		const untouched = planTopicLeave(card, initial);
		expect(untouched.needsConfirmation).toBe(false);
		expect(untouched.writes).toEqual([]);
		expect(leaveAction(fields, {})).toBe('advance');

		const partialState = gradeMilestoneField(card, initial, 'what', 'learned');
		const partial = planTopicLeave(card, partialState);
		expect(partial.needsConfirmation).toBe(true);
		expect(partial.writes).toEqual([]);
		expect(leaveAction(fields, { what: 'learned' })).toBe('confirm');

		const completeState = gradeMilestoneField(card, partialState, 'when', 'unlearned');
		const complete = planTopicLeave(card, completeState);
		expect(complete.needsConfirmation).toBe(false);
		expect(complete.writes).toEqual([
			{ milestoneId: 1, verdicts: { what: 'learned', when: 'unlearned' } }
		]);
		expect(leaveAction(fields, { what: 'learned', when: 'unlearned' })).toBe('write');
	});
});

describe('Milestone verdict validation', () => {
	it('accepts exactly the gradeable fields and nothing else', () => {
		const fields = gradeableFields([
			{ key: 'what', text: 'A clock', notApplicable: false },
			{ key: 'when', text: '1864', notApplicable: false }
		]);

		expect(verdictsMatchCard(fields, { what: 'learned', when: 'unlearned' })).toBe(true);
		expect(verdictsMatchCard(fields, { what: 'learned' })).toBe(false);
		expect(
			verdictsMatchCard(fields, { what: 'learned', when: 'learned', why: 'learned' })
		).toBe(false);
		expect(verdictsMatchCard(fields, { what: 'learned', when: 'maybe' } as never)).toBe(false);
	});
});
