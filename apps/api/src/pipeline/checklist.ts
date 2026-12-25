/** The commands that install a Tour, in dependency order. */
export type PipelineStep = 'db-init' | 'persist';

type StepDefinition = {
	id: PipelineStep;
	command: string;
	summary: string;
};

export const PIPELINE_STEPS: readonly StepDefinition[] = [
	{
		id: 'db-init',
		command: 'pnpm db:init --dev|--prod',
		summary: 'database schema'
	},
	{
		id: 'persist',
		command: 'pnpm tour:persist --dev|--prod --file <yaml>',
		summary: 'validate and install the Content YAML (docs/content-format.md)'
	}
];

const STEP_BY_ID = new Map(PIPELINE_STEPS.map((step) => [step.id, step]));

export type PipelineChecklist = {
	/** Steps the command verified as ready. */
	completed?: readonly PipelineStep[];
	/** The command being run, when it is waiting on a prerequisite. */
	current?: PipelineStep;
	/** The first missing prerequisite and what the operator must do about it. */
	missing?: { step: PipelineStep; detail: string };
	/** The next command after a successful step. */
	next?: PipelineStep;
	/** Concrete command overrides, e.g. the instance-specific db:init invocation. */
	commands?: Partial<Record<PipelineStep, string>>;
};

type Status = 'complete' | 'current' | 'missing' | 'next' | 'pending';

const MARKERS: Record<Status, string> = {
	complete: '[x]',
	current: '[>]',
	missing: '[!]',
	next: '[>]',
	pending: '[ ]'
};

const SUFFIXES: Record<Status, string> = {
	complete: 'done',
	current: 'current step',
	missing: 'missing',
	next: 'next',
	pending: 'pending'
};

/**
 * Renders the installation checklist from freshly checked artifacts. Only the
 * steps the command verified are marked complete; the rest stay pending until
 * the checklist names them current, next or missing.
 */
export function formatPipelineChecklist(checklist: PipelineChecklist = {}): string {
	const completed = new Set(checklist.completed ?? []);
	const lines = ['Tour installation checklist:'];

	for (const [index, step] of PIPELINE_STEPS.entries()) {
		const status = statusOf(step.id, completed, checklist);
		const command = commandFor(step.id, checklist.commands);
		const detail =
			status === 'missing' && checklist.missing ? `: ${checklist.missing.detail}` : '';
		lines.push(
			`  ${MARKERS[status]} ${index + 1}. ${command} — ${step.summary} ` +
				`(${SUFFIXES[status]}${detail})`
		);
	}

	if (checklist.missing) {
		lines.push(`Run ${commandFor(checklist.missing.step, checklist.commands)} first.`);
	} else if (checklist.next) {
		lines.push(`Next: ${commandFor(checklist.next, checklist.commands)}`);
	}

	return lines.join('\n');
}

function statusOf(
	step: PipelineStep,
	completed: ReadonlySet<PipelineStep>,
	checklist: PipelineChecklist
): Status {
	if (checklist.missing?.step === step) return 'missing';
	if (completed.has(step)) return 'complete';
	if (checklist.current === step) return 'current';
	if (checklist.next === step) return 'next';
	return 'pending';
}

function commandFor(
	step: PipelineStep,
	overrides?: Partial<Record<PipelineStep, string>>
): string {
	const override = overrides?.[step];
	if (override !== undefined) return override;
	return STEP_BY_ID.get(step)?.command ?? step;
}
