import { eq, inArray } from 'drizzle-orm';
import type { SusaninDatabase } from './index';
import { milestones } from './schema';

/** Read surface shared by a database handle and its transaction. */
type MilestoneReader = Pick<SusaninDatabase, 'select'>;

/**
 * A Topic's primary Milestone is its first ordered one. Single-card reads and
 * drafts use it while Milestone storage may hold more than one per Topic.
 */
export function primaryMilestoneIdsByTopic(
	db: MilestoneReader,
	topicIds: readonly number[]
): Map<number, number> {
	const primaryByTopic = new Map<number, number>();
	if (topicIds.length === 0) return primaryByTopic;

	const rows = db
		.select({ id: milestones.id, topicId: milestones.topicId })
		.from(milestones)
		.where(inArray(milestones.topicId, [...topicIds]))
		.orderBy(milestones.topicId, milestones.position)
		.all();

	for (const milestone of rows) {
		if (!primaryByTopic.has(milestone.topicId)) {
			primaryByTopic.set(milestone.topicId, milestone.id);
		}
	}

	return primaryByTopic;
}

/** Returns a Topic's primary Milestone id, when the Topic owns any Milestone. */
export function primaryMilestoneId(
	db: MilestoneReader,
	topicId: number
): number | undefined {
	return db
		.select({ id: milestones.id })
		.from(milestones)
		.where(eq(milestones.topicId, topicId))
		.orderBy(milestones.position)
		.limit(1)
		.get()?.id;
}
