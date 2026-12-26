import { describe, expect, it } from 'vitest';
import {
	allTopicsState,
	preselectedTopicIds,
	runFromSection,
	runnableTopics,
	toggleAllTopics,
	type MilestoneCard,
	type SectionRun,
	type SectionTopicCard,
	type TopicProgress
} from '@susanin/shared';

function milestone(id: number, name = 'Overview'): MilestoneCard {
	return {
		id,
		position: 1,
		name,
		fields: [{ key: 'what', text: 'A fact' }]
	};
}

function progress(learned: number, unlearned = 0, untouched = 0): TopicProgress {
	return { learned, unlearned, untouched };
}

function topic(
	id: number,
	position: number,
	topicProgress: TopicProgress,
	milestones: MilestoneCard[] = [milestone(id * 10)]
): SectionTopicCard {
	return {
		id,
		position,
		name: `Topic ${id}`,
		milestones,
		progress: topicProgress
	};
}

describe('single-Section Topic selection', () => {
	it('lists runnable Topics in route order and drops Topics with no visible Milestone', () => {
		const topics = runnableTopics([
			topic(3, 3, progress(1)),
			{ ...topic(2, 2, progress(0, 0, 1)), milestones: [] },
			topic(1, 1, progress(0, 1))
		]);

		expect(topics.map((item) => item.id)).toEqual([1, 3]);
	});

	it('preselects Topics with any Untouched or Unlearned applicable field', () => {
		const topics = [
			topic(1, 1, progress(0, 0, 4)),
			topic(2, 2, progress(2, 1, 1)),
			topic(3, 3, progress(4, 0, 0)),
			topic(4, 4, progress(2, 0, 2))
		];

		expect(preselectedTopicIds(topics)).toEqual([1, 2, 4]);
	});

	it('reports none, some and all selected states for the All checkbox', () => {
		const topics = [topic(1, 1, progress(1)), topic(2, 2, progress(1))];

		expect(allTopicsState(topics, [])).toBe('none');
		expect(allTopicsState(topics, [1])).toBe('some');
		expect(allTopicsState(topics, [1, 2])).toBe('all');
	});

	it('toggling All selects every listed Topic or clears them when all are selected', () => {
		const topics = [
			topic(1, 1, progress(1)),
			topic(2, 2, progress(1)),
			topic(3, 3, progress(1))
		];

		expect(toggleAllTopics(topics, [])).toEqual([1, 2, 3]);
		expect(toggleAllTopics(topics, [2])).toEqual([1, 2, 3]);
		expect(toggleAllTopics(topics, [1, 2, 3])).toEqual([]);
	});

	it('starts the section Run with only selected Topics in route order', () => {
		const section: SectionRun = {
			section: { number: 2, name: 'Old Town' },
			topicCount: 3,
			cards: [
				topic(1, 1, progress(1)),
				topic(2, 2, progress(1)),
				topic(3, 3, progress(1))
			]
		};

		const run = runFromSection(section, [3, 1]);

		expect(run.kind).toBe('section');
		expect(run.cards.map((card) => card.id)).toEqual([1, 3]);
		expect(run.cards[0].milestones[0]).toEqual(milestone(10));
		expect(runFromSection(section).cards.map((card) => card.id)).toEqual([1, 2, 3]);
	});
});
