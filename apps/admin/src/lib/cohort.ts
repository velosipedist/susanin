import type { AdminCohortResponse, Group } from '@susanin/shared';

/** Reads one Section's Group from the cohort map, or null when unassigned or absent. */
export function sectionGroup(
	cohort: AdminCohortResponse,
	sectionNumber: number
): Group | null {
	return cohort.sections.find((section) => section.number === sectionNumber)?.group ?? null;
}
