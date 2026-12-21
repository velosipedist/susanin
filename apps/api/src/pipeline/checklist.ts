/** The four commands that install a Tour, in dependency order. */
export type PipelineStep = 'db-init' | 'parse-sides' | 'parse-topics' | 'persist';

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
		id: 'parse-sides',
		command: 'pnpm tour:parse:sides --syllabus <pdf> --out <json>',
		summary: 'Sides cache from the Syllabus PDF'
	},
	{
		id: 'parse-topics',
		command:
			'pnpm tour:parse:topics --brief <pdf> --sides <json> --out <yaml> --alias <alias> --name <name>',
		summary: 'Content file from the Brief PDF'
	},
	{
		id: 'persist',
		command: 'pnpm tour:persist --dev|--prod --file <yaml>',
		summary: 'install the Content file'
	}
];

const STEP_INDEX = new Map(PIPELINE_STEPS.map((step, index) => [step.id, index]));
const STEP_BY_ID = new Map(PIPELINE_STEPS.map((step) => [step.id, step]));

/** A missing or invalid artifact that blocks the command that needs it. */
export class PipelinePrerequisiteError extends Error {
	constructor(
		readonly pipelineStep: PipelineStep,
		message: string
	) {
		super(message);
		this.name = 'PipelinePrerequisiteError';
	}
}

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

type Status = 'complete' | 'current' | 'missing' | 'next' | 'pending' | 'unchecked';

const MARKERS: Record<Status, string> = {
	complete: '[x]',
	current: '[>]',
	missing: '[!]',
	next: '[>]',
	pending: '[ ]',
	unchecked: '[-]'
};

const SUFFIXES: Record<Status, string> = {
	complete: 'done',
	current: 'current step',
	missing: 'missing',
	next: 'next',
	pending: 'pending',
	unchecked: 'not checked by this command'
};

/**
 * Renders the same four-step installation checklist from freshly checked
 * artifacts. Only the command's direct prerequisites are marked complete;
 * earlier steps it did not inspect stay explicitly unchecked, so the checklist
 * never claims a state that was not read from an artifact.
 */
export function formatPipelineChecklist(checklist: PipelineChecklist = {}): string {
	const completed = new Set(checklist.completed ?? []);
	const active = checklist.current ?? checklist.next;
	const activeIndex = active === undefined ? -1 : (STEP_INDEX.get(active) ?? -1);
	const lastCompletedIndex = Math.max(
		-1,
		...[...completed].map((step) => STEP_INDEX.get(step) ?? -1)
	);
	const frontierIndex = Math.max(activeIndex, lastCompletedIndex);
	const lines = ['Tour installation checklist:'];

	for (const [index, step] of PIPELINE_STEPS.entries()) {
		const status = statusOf(step.id, index, completed, frontierIndex, checklist);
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
	index: number,
	completed: ReadonlySet<PipelineStep>,
	frontierIndex: number,
	checklist: PipelineChecklist
): Status {
	if (checklist.missing?.step === step) return 'missing';
	if (completed.has(step)) return 'complete';
	if (checklist.current === step) return 'current';
	if (checklist.next === step) return 'next';
	if (index < frontierIndex) return 'unchecked';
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
