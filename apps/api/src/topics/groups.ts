import { GROUPS, type Group } from '@susanin/shared';

/**
 * Bootstraps the group→section map for a Content file whose Sections have no
 * Group yet: the detected Sections, in number order, become five contiguous
 * chunks across Groups A–E. Chunk sizes differ by at most one and any extras go
 * to the earlier Groups. Computed from every detected Section, so an empty or
 * partially authored Section still receives a stable assignment.
 */
export function bootstrapGroupMap(
	sections: ReadonlyArray<{ number: number }>
): Map<number, Group> {
	const ordered = [...sections].sort((left, right) => left.number - right.number);
	const chunkSize = Math.floor(ordered.length / GROUPS.length);
	const extras = ordered.length % GROUPS.length;
	const groups = new Map<number, Group>();

	let index = 0;
	for (const [groupIndex, group] of GROUPS.entries()) {
		const size = chunkSize + (groupIndex < extras ? 1 : 0);
		for (let count = 0; count < size; count += 1) {
			groups.set(ordered[index].number, group);
			index += 1;
		}
	}
	return groups;
}
