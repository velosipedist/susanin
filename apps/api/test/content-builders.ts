/** Builds a Content-file object with every required Field key present. */
export function contentFields(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return { what: {}, when: {}, where: {}, why: {}, who: {}, how: {}, ...overrides };
}

/** One Content-file Milestone with all six Field entries materialised. */
export function contentMilestone(
	name = 'Overview',
	fieldOverrides: Record<string, unknown> = {}
): Record<string, unknown> {
	return { name, fields: contentFields(fieldOverrides) };
}

/** One Content-file Topic, defaulting to a single Overview Milestone. */
export function contentTopic(
	name: string,
	input: {
		side?: string | null;
		fields?: Record<string, unknown>;
		milestones?: unknown[];
	} = {}
): Record<string, unknown> {
	const topic: Record<string, unknown> = {
		name,
		milestones: input.milestones ?? [contentMilestone('Overview', input.fields)]
	};
	if (input.side !== undefined) topic.side = input.side;
	return topic;
}
