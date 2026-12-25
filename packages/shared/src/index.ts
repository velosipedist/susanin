/** Narrows an unknown value to one of a fixed set of string literals. */
function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
	return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/** Where an account stands in the bot's onboarding flow. */
export const ONBOARDING_STAGES = ['awaiting-invite', 'ready'] as const;

export type OnboardingStage = (typeof ONBOARDING_STAGES)[number];

export function isOnboardingStage(value: unknown): value is OnboardingStage {
	return isOneOf(ONBOARDING_STAGES, value);
}

/** The six prompts every topic is answered by, in canonical order. */
export const FIELD_KEYS = ['what', 'when', 'where', 'why', 'who', 'how'] as const;

export type FieldKey = (typeof FIELD_KEYS)[number];

export function isFieldKey(value: unknown): value is FieldKey {
	return isOneOf(FIELD_KEYS, value);
}

/**
 * Which part of the coach a topic belongs to; null when unset.
 * @deprecated Retained for stored Topic data and Content file compatibility;
 * accepted values are unchanged, but new code must not rely on Side.
 */
export const SIDES = ['left', 'supplementary', 'right'] as const;

/** @deprecated Retained for stored Topic data and Content file compatibility. */
export type Side = (typeof SIDES)[number];

export function isSide(value: unknown): value is Side {
	return isOneOf(SIDES, value);
}

/** A graded verdict. Absence of a row means Untouched. */
export const FIELD_STATE_VALUES = ['learned', 'unlearned'] as const;

export type FieldStateValue = (typeof FIELD_STATE_VALUES)[number];

export function isFieldStateValue(value: unknown): value is FieldStateValue {
	return isOneOf(FIELD_STATE_VALUES, value);
}

/** Verdicts for one Milestone card, keyed by field. */
export type Verdicts = Partial<Record<FieldKey, FieldStateValue>>;

/** A field as stored: authored text, or marked not applicable, or still empty. */
export type CardFieldInput = {
	key: FieldKey;
	text: string;
	notApplicable: boolean;
};

/** A field as it appears on a learner's card. Only authored, applicable fields. */
export type CardField = {
	key: FieldKey;
	text: string;
};

/** One stored Milestone of a Topic as learner cards are built from it. */
export type MilestoneInput = {
	id: number;
	position: number;
	name: string;
	fields: CardFieldInput[];
};

/** One visible Milestone on a learner card, carrying only gradeable fields. */
export type MilestoneCard = {
	id: number;
	position: number;
	name: string;
	fields: CardField[];
};

/** Per-Topic progress counts over authored, applicable Milestone fields. */
export type TopicProgress = {
	learned: number;
	unlearned: number;
	untouched: number;
};

/**
 * One stored Topic handed to the learner card builder. Side is not part of any
 * learner read model.
 */
export type TopicInput = {
	id: number;
	position: number;
	name: string;
	milestones: MilestoneInput[];
};

/** One Topic rendered as a card with its ordered visible Milestones. */
export type TopicCard = {
	id: number;
	position: number;
	name: string;
	milestones: MilestoneCard[];
};

/** One section card: a Topic with its ordered Milestones and this Account's counts. */
export type SectionTopicCard = TopicCard & {
	progress: TopicProgress;
};

/** One section's cards in route order; Topics with no visible Milestone are omitted. */
export type SectionRun = {
	section: { number: number; name: string };
	topicCount: number;
	cards: SectionTopicCard[];
};

/** A Quiz run is either still open for replies or finished. */
export const QUIZ_RUN_STATUSES = ['incomplete', 'completed'] as const;

export type QuizRunStatus = (typeof QUIZ_RUN_STATUSES)[number];

export function isQuizRunStatus(value: unknown): value is QuizRunStatus {
	return isOneOf(QUIZ_RUN_STATUSES, value);
}

export const TOUR_RUN_KINDS = ['learn-new', 'repeat-gaps'] as const;

export type TourRunKind = (typeof TOUR_RUN_KINDS)[number];

/** How a run was started: the whole Tour, its gaps, or one section on its own. */
export const RUN_KINDS = [...TOUR_RUN_KINDS, 'section'] as const;

export type RunKind = (typeof RUN_KINDS)[number];

export function isTourRunKind(value: unknown): value is TourRunKind {
	return isOneOf(TOUR_RUN_KINDS, value);
}

/** One card in a flat run, carrying the section it belongs to. */
export type RunCard = TopicCard & {
	section: { number: number; name: string };
	topicCount: number;
};

/** A flat list of Topic cards across sections, walked as one run. */
export type Run = {
	kind: RunKind;
	cards: RunCard[];
};

export type RunSectionInput = {
	section: { number: number; name: string };
	topics: readonly TopicInput[];
};

/** A Quiz run as the list sees it: absent, open with replies, or completed. */
export type QuizSummaryStatus = QuizRunStatus | 'none';

/** One run type's progress for one learner on one Quiz. */
export type QuizRunSummary = {
	status: QuizSummaryStatus;
	answered: number;
	total: number;
};

/** A Feedback Run's summary, with whether Learn should be offered at all. */
export type QuizFeedbackSummary = QuizRunSummary & {
	available: boolean;
};

/** One Quiz row on the learner list. */
export type QuizSummary = {
	code: string;
	name: string;
	rating: number | null;
	blind: QuizRunSummary;
	feedback: QuizFeedbackSummary;
};

export type QuizListResponse = {
	quizzes: QuizSummary[];
};

/** One Option as a run screen sees it; Blind payloads never carry correctness. */
export type QuizOptionView = {
	id: number;
	text: string;
};

/**
 * One Slot's four Options in stored order; the app shuffles display order per
 * entrance.
 */
export type QuizSlotView = {
	position: number;
	options: QuizOptionView[];
};

/** One Question with either Slots or four whole-answer Options. */
export type QuizQuestionView = {
	number: number;
	text: string;
	slots: QuizSlotView[];
	/**
	 * Whole-answer Options for a Slot-less Question in stored order; empty when
	 * Slots exist.
	 */
	options: QuizOptionView[];
};

/** A chosen Option: a Slot position, or null for a Slot-less whole answer. */
export type QuizReplyChoice = {
	slot: number | null;
	optionId: number;
};

/** One run's stored replies, keyed by Question number. */
export type QuizRunReplies = Record<string, QuizReplyChoice[]>;

/** The full run payload shared by Blind and Feedback run screens. */
export type QuizRunView = {
	code: string;
	name: string;
	status: QuizRunStatus;
	answered: number;
	total: number;
	questions: QuizQuestionView[];
	replies: QuizRunReplies;
};

/** A Blind Run also carries the Question numbers marked Don't know. */
export type QuizBlindRunView = QuizRunView & {
	dontKnow: number[];
};

/**
 * One submitted Feedback choice: whether it was right and, when wrong, the
 * correct Option for that Slot. A Slot-less Question carries a null Slot.
 */
export type QuizFeedbackChoiceReveal = {
	slot: number | null;
	correct: boolean;
	/** The correct Option id, revealed only for a wrong choice. */
	correctOptionId: number | null;
};

/** Right/wrong detail for one submitted Feedback Question, all-or-nothing overall. */
export type QuizFeedbackReveal = {
	correct: boolean;
	choices: QuizFeedbackChoiceReveal[];
};

/** Reveals for the Questions already submitted in a Feedback Run, keyed by number. */
export type QuizFeedbackReveals = Record<string, QuizFeedbackReveal>;

/** A Feedback Run payload: the shared run view plus the submitted answers' reveals. */
export type QuizFeedbackRunView = QuizRunView & {
	reveals: QuizFeedbackReveals;
};

/** The reply body for one Question: exactly one choice per expected blank. */
export type QuizReplyBody = {
	choices: QuizReplyChoice[];
};

/** Counts only: a Blind Result never names the Questions that failed. */
export type QuizResultCounts = {
	correct: number;
	failed: number;
	total: number;
};

/** The shape a reply rule needs: Slots in stored order, or none. */
export type QuizQuestionShape = {
	slots: readonly { position: number }[];
};

/** Slot positions to answer, or the single whole-answer null for a Slot-less Question. */
export function questionSlotPositions(question: QuizQuestionShape): (number | null)[] {
	return question.slots.length === 0 ? [null] : question.slots.map((slot) => slot.position);
}

/**
 * The Slot whose Options the run screen shows. A Question with Slots always
 * shows one Slot's Options: the focused Slot while it exists, else the first
 * Slot. A Slot-less Question shows its whole-answer Options instead.
 */
export function focusedSlotPosition(
	question: QuizQuestionShape,
	focused: number | null
): number | null {
	const positions = questionSlotPositions(question);
	if (focused !== null && positions.includes(focused)) return focused;
	return positions[0] ?? null;
}

/**
 * True only when the reply has exactly one choice for every Slot, or exactly
 * one whole answer for a Slot-less Question, and no choice for anything else.
 */
export function replyChoicesComplete(
	question: QuizQuestionShape,
	choices: readonly QuizReplyChoice[]
): boolean {
	const expected = questionSlotPositions(question);
	if (choices.length !== expected.length) return false;

	const seen = new Set<number | null>();
	for (const choice of choices) {
		if (!expected.includes(choice.slot) || seen.has(choice.slot)) return false;
		seen.add(choice.slot);
	}

	return true;
}

/**
 * A Question is resolved either by a complete answer or by a Don't know marker,
 * which deliberately answers it without choosing an Option.
 */
export function questionAnswered(
	question: QuizQuestionShape,
	choices: readonly QuizReplyChoice[],
	dontKnow: boolean
): boolean {
	return dontKnow || replyChoicesComplete(question, choices);
}

/**
 * Next stays enabled on a Question with Slots: while blanks remain it moves
 * focus to the next one. A Slot-less Question has no focus step, so Next needs
 * its whole answer first.
 */
export function nextReady(
	question: QuizQuestionShape,
	choices: readonly QuizReplyChoice[]
): boolean {
	return question.slots.length > 0 || replyChoicesComplete(question, choices);
}

/** The next unanswered Question after `currentIndex`, wrapping at the end. */
export function nextUnansweredIndex(
	questionCount: number,
	currentIndex: number,
	answered: readonly boolean[]
): number | null {
	for (let step = 1; step <= questionCount; step += 1) {
		const candidate = (currentIndex + step) % questionCount;
		if (!answered[candidate]) return candidate;
	}
	return null;
}

/** The first unanswered Question when a run starts or resumes; null when none. */
export function firstUnansweredIndex(answered: readonly boolean[]): number | null {
	const index = answered.findIndex((value) => !value);
	return index === -1 ? null : index;
}

/** The Finish predicate: every Question is fully replied. */
export function finishReady(answered: readonly boolean[]): boolean {
	return answered.length > 0 && answered.every(Boolean);
}

/** The list ring's fraction: answered Questions over total, clamped to 0–1. */
export function runProgressFraction(answered: number, total: number): number {
	if (total <= 0) return 0;
	return Math.min(1, Math.max(0, answered / total));
}

/** Blind and Feedback result counts from each Question's all-or-nothing correctness. */
export function quizResultCounts(correctByQuestion: readonly boolean[]): QuizResultCounts {
	const correct = correctByQuestion.filter(Boolean).length;
	const total = correctByQuestion.length;
	return { correct, failed: total - correct, total };
}

/**
 * The Rating is the share of Questions answered right in the latest completed
 * Blind Result, rounded to a whole percentage. No completed result means no
 * Rating at all — null, never zero.
 */
export function quizRating(result: { correct: number; total: number } | null): number | null {
	if (!result || result.total <= 0) return null;
	return Math.round((result.correct / result.total) * 100);
}

/**
 * An unfinished Blind Run stays invisible — `none` — until its first reply.
 * A completed run always reports `completed`.
 */
export function blindRunSummaryStatus(
	status: QuizRunStatus | null,
	hasReply: boolean
): QuizSummaryStatus {
	if (!status) return 'none';
	if (status === 'completed') return 'completed';
	return hasReply ? 'incomplete' : 'none';
}

/**
 * Learn appears while the latest Blind Result has failed Questions or a
 * Feedback pass is still open. A perfect Blind Result hides it.
 */
export function feedbackAvailable(
	failedInLatestBlindResult: number | null,
	feedbackStatus: QuizRunStatus | null
): boolean {
	return feedbackStatus === 'incomplete' || (failedInLatestBlindResult ?? 0) > 0;
}

/**
 * Keeps authored, applicable fields in canonical What, When, Where, Why, Who,
 * How order. Empty and marked-not-applicable fields are never gradeable.
 */
export function gradeableFields(fields: readonly CardFieldInput[]): CardField[] {
	const gradeable: CardField[] = [];
	for (const key of FIELD_KEYS) {
		const field = fields.find((candidate) => candidate.key === key);
		if (field && !field.notApplicable && field.text.trim() !== '') {
			gradeable.push({ key, text: field.text });
		}
	}
	return gradeable;
}

/** Orders Milestones by position and drops any with no gradeable fields. */
export function buildMilestoneCards(milestones: readonly MilestoneInput[]): MilestoneCard[] {
	const ordered = [...milestones].sort((left, right) => left.position - right.position);
	const cards: MilestoneCard[] = [];

	for (const milestone of ordered) {
		const fields = gradeableFields(milestone.fields);
		if (fields.length === 0) continue;

		cards.push({
			id: milestone.id,
			position: milestone.position,
			name: milestone.name,
			fields
		});
	}

	return cards;
}

/** Counts one Milestone's gradeable fields by the Account's verdicts. */
export function progressCounts(fields: readonly CardField[], verdicts: Verdicts): TopicProgress {
	const progress: TopicProgress = { learned: 0, unlearned: 0, untouched: 0 };

	for (const field of fields) {
		const value = verdicts[field.key];
		if (value === 'learned') progress.learned += 1;
		else if (value === 'unlearned') progress.unlearned += 1;
		else progress.untouched += 1;
	}

	return progress;
}

/** Counts a Topic's visible Milestone fields by the Account's per-Milestone verdicts. */
export function topicProgress(
	milestones: readonly MilestoneCard[],
	verdictsByMilestone: Readonly<Record<number, Verdicts>>
): TopicProgress {
	const total: TopicProgress = { learned: 0, unlearned: 0, untouched: 0 };

	for (const milestone of milestones) {
		const counts = progressCounts(milestone.fields, verdictsByMilestone[milestone.id] ?? {});
		total.learned += counts.learned;
		total.unlearned += counts.unlearned;
		total.untouched += counts.untouched;
	}

	return total;
}

/**
 * Orders Topics by route position, drops Topics with no visible Milestone, and
 * attaches each Topic's progress over its authored, applicable Milestone fields.
 */
export function buildSectionRun(
	section: { number: number; name: string },
	topics: readonly TopicInput[],
	verdictsByMilestone: Readonly<Record<number, Verdicts>> = {}
): SectionRun {
	const ordered = [...topics].sort((left, right) => left.position - right.position);
	const cards: SectionTopicCard[] = [];

	for (const topic of ordered) {
		const milestones = buildMilestoneCards(topic.milestones);
		if (milestones.length === 0) continue;

		cards.push({
			id: topic.id,
			position: topic.position,
			name: topic.name,
			milestones,
			progress: topicProgress(milestones, verdictsByMilestone)
		});
	}

	return { section, topicCount: ordered.length, cards };
}

/** Lifts a section's cards into the flat shape the run screen walks. */
function sectionRunCards(sectionRun: SectionRun): RunCard[] {
	return sectionRun.cards.map((card) => ({
		id: card.id,
		position: card.position,
		name: card.name,
		milestones: card.milestones,
		section: sectionRun.section,
		topicCount: sectionRun.topicCount
	}));
}

/**
 * Topics a single-Section picker lists: runnable Topics (with at least one
 * visible Milestone) in route order.
 */
export function runnableTopics<T extends TopicCard>(topics: readonly T[]): T[] {
	return [...topics]
		.filter((topic) => topic.milestones.length > 0)
		.sort((left, right) => left.position - right.position);
}

/** True when any authored, applicable Milestone Field is not Learned. */
function topicNeedsStudy(topic: Pick<SectionTopicCard, 'progress'>): boolean {
	return topic.progress.unlearned + topic.progress.untouched > 0;
}

/** Topics checked by default before a single-Section Run, in route order. */
export function preselectedTopicIds(topics: readonly SectionTopicCard[]): number[] {
	return runnableTopics(topics)
		.filter(topicNeedsStudy)
		.map((topic) => topic.id);
}

/** The state of the Topic picker's All checkbox. */
export type TopicSelectionState = 'none' | 'some' | 'all';

/** What the picker's All checkbox shows for the currently checked listed Topics. */
export function allTopicsState(
	topics: readonly Pick<TopicCard, 'id'>[],
	selectedIds: readonly number[]
): TopicSelectionState {
	if (topics.length === 0) return 'none';

	const selected = new Set(selectedIds);
	const count = topics.filter((topic) => selected.has(topic.id)).length;
	if (count === 0) return 'none';
	if (count === topics.length) return 'all';
	return 'some';
}

/** Toggling All checks every listed Topic, or clears them when all are checked. */
export function toggleAllTopics(
	topics: readonly Pick<TopicCard, 'id'>[],
	selectedIds: readonly number[]
): number[] {
	if (allTopicsState(topics, selectedIds) === 'all') return [];
	return topics.map((topic) => topic.id);
}

/**
 * Lifts a single section's Run into the flat shape the run screen walks. When
 * selected Topic ids are given, only those Topics are kept in route order.
 */
export function runFromSection(
	sectionRun: SectionRun,
	selectedTopicIds?: readonly number[]
): Run {
	if (!selectedTopicIds) {
		return { kind: 'section', cards: sectionRunCards(sectionRun) };
	}

	const selected = new Set(selectedTopicIds);
	const chosen: SectionRun = {
		...sectionRun,
		cards: sectionRun.cards.filter((card) => selected.has(card.id))
	};
	return { kind: 'section', cards: sectionRunCards(chosen) };
}

/**
 * Flattens sections into one run in section-number and route order. Topics
 * without a visible Milestone are omitted, so a run never lands on an empty card.
 */
export function buildRun(kind: RunKind, sections: readonly RunSectionInput[]): Run {
	const ordered = [...sections].sort(
		(left, right) => left.section.number - right.section.number
	);

	return {
		kind,
		cards: ordered.flatMap((input) =>
			sectionRunCards(buildSectionRun(input.section, input.topics))
		)
	};
}

/**
 * The Tour sections a run walks, in ascending number order. Learn new takes
 * every section; Repeat takes only sections holding at least one Unlearned field.
 */
export function selectedSectionNumbers(
	kind: TourRunKind,
	sections: readonly { number: number; unlearned: number }[]
): number[] {
	return [...sections]
		.sort((left, right) => left.number - right.number)
		.filter((section) => kind === 'learn-new' || section.unlearned > 0)
		.map((section) => section.number);
}

/**
 * Next and Back over the flat run. Back stays on the first card (the control is
 * disabled there); Next past the last card returns null, meaning the run is
 * exhausted and the learner goes home.
 */
export function stepRun(
	cardCount: number,
	cardIndex: number,
	action: 'next' | 'back'
): number | null {
	if (action === 'back') return cardIndex > 0 ? cardIndex - 1 : 0;
	return cardIndex + 1 < cardCount ? cardIndex + 1 : null;
}

/** One Milestone's in-memory verdicts and revealed field while studying a Topic. */
export type MilestoneStudy = {
	verdicts: Verdicts;
	revealed: FieldKey | null;
};

/** The current Topic's in-memory study state across all its visible Milestones. */
export type TopicStudyState = {
	milestoneIndex: number;
	milestones: Record<number, MilestoneStudy>;
};

/** Starts a Topic with the first visible Milestone active and every Milestone empty. */
export function startTopicStudyState(topic: Pick<TopicCard, 'milestones'>): TopicStudyState {
	const milestones: Record<number, MilestoneStudy> = {};
	for (const milestone of topic.milestones) {
		milestones[milestone.id] = { verdicts: {}, revealed: null };
	}
	return { milestoneIndex: 0, milestones };
}

/** The Milestone currently shown for one Topic. */
export function currentTopicMilestone(
	topic: Pick<TopicCard, 'milestones'>,
	state: TopicStudyState
): MilestoneCard | null {
	return topic.milestones[state.milestoneIndex] ?? null;
}

/** One Milestone's in-memory study state, defaulting to empty when unseen. */
export function milestoneStudyState(state: TopicStudyState, milestoneId: number): MilestoneStudy {
	return state.milestones[milestoneId] ?? { verdicts: {}, revealed: null };
}

/** Switches the visible Milestone in memory without altering any Milestone's work. */
export function switchTopicMilestone(
	topic: Pick<TopicCard, 'milestones'>,
	state: TopicStudyState,
	milestoneIndex: number
): TopicStudyState {
	if (milestoneIndex < 0 || milestoneIndex >= topic.milestones.length) return state;
	return { ...state, milestoneIndex };
}

/** Records one verdict on the current Milestone, revealing a Forgot field. */
export function gradeMilestoneField(
	topic: Pick<TopicCard, 'milestones'>,
	state: TopicStudyState,
	key: FieldKey,
	value: FieldStateValue
): TopicStudyState {
	const milestone = currentTopicMilestone(topic, state);
	if (!milestone) return state;

	const study = milestoneStudyState(state, milestone.id);
	let revealed = study.revealed;
	if (value === 'unlearned') revealed = key;
	else if (study.revealed === key) revealed = null;

	return {
		...state,
		milestones: {
			...state.milestones,
			[milestone.id]: {
				verdicts: { ...study.verdicts, [key]: value },
				revealed
			}
		}
	};
}

/** Toggles the reveal of one field on the current Milestone. */
export function toggleMilestoneReveal(
	topic: Pick<TopicCard, 'milestones'>,
	state: TopicStudyState,
	key: FieldKey
): TopicStudyState {
	const milestone = currentTopicMilestone(topic, state);
	if (!milestone) return state;

	const study = milestoneStudyState(state, milestone.id);

	return {
		...state,
		milestones: {
			...state.milestones,
			[milestone.id]: {
				...study,
				revealed: study.revealed === key ? null : key
			}
		}
	};
}

export type MilestoneProgressStatus = 'untouched' | 'partial' | 'complete';

/** Classifies one visible Milestone from its own verdicts. */
export function classifyMilestone(
	fields: readonly CardField[],
	verdicts: Verdicts
): MilestoneProgressStatus {
	const graded = fields.filter((field) => isFieldStateValue(verdicts[field.key])).length;
	if (graded === 0) return 'untouched';
	if (graded === fields.length) return 'complete';
	return 'partial';
}

export type LeaveAction = 'write' | 'confirm' | 'advance';

/**
 * The single-Milestone leaving rule: a fully graded Milestone is written, a
 * partly graded one asks first, and an untouched one advances silently.
 */
export function leaveAction(fields: readonly CardField[], verdicts: Verdicts): LeaveAction {
	switch (classifyMilestone(fields, verdicts)) {
		case 'untouched':
			return 'advance';
		case 'complete':
			return 'write';
		case 'partial':
			return 'confirm';
	}
}

export type MilestoneLeaveWrite = {
	milestoneId: number;
	verdicts: Verdicts;
};

export type TopicLeavePlan = {
	/** Complete Milestones to save, each with exactly its gradeable verdicts. */
	writes: MilestoneLeaveWrite[];
	/** Milestones with some but not all fields graded; any one asks once on leave. */
	partialMilestoneIds: number[];
	/** Milestones with zero verdicts; no write is needed. */
	untouchedMilestoneIds: number[];
	needsConfirmation: boolean;
};

/** Exact gradeable verdicts for one complete Milestone. */
function completeMilestoneVerdicts(fields: readonly CardField[], verdicts: Verdicts): Verdicts {
	const complete: Verdicts = {};
	for (const field of fields) {
		const value = verdicts[field.key];
		if (isFieldStateValue(value)) complete[field.key] = value;
	}
	return complete;
}

/**
 * Plans leaving the current Topic: complete Milestones are written, untouched
 * ones need no write, and any partial Milestone triggers one confirmation.
 * Choosing Discard keeps the same complete-Milestone writes and drops partials.
 */
export function planTopicLeave(
	topic: Pick<TopicCard, 'milestones'>,
	state: Pick<TopicStudyState, 'milestones'>
): TopicLeavePlan {
	const writes: MilestoneLeaveWrite[] = [];
	const partialMilestoneIds: number[] = [];
	const untouchedMilestoneIds: number[] = [];

	for (const milestone of topic.milestones) {
		const verdicts = state.milestones[milestone.id]?.verdicts ?? {};
		const status = classifyMilestone(milestone.fields, verdicts);

		if (status === 'complete') {
			writes.push({
				milestoneId: milestone.id,
				verdicts: completeMilestoneVerdicts(milestone.fields, verdicts)
			});
		} else if (status === 'partial') {
			partialMilestoneIds.push(milestone.id);
		} else {
			untouchedMilestoneIds.push(milestone.id);
		}
	}

	return {
		writes,
		partialMilestoneIds,
		untouchedMilestoneIds,
		needsConfirmation: partialMilestoneIds.length > 0
	};
}

/** True only when every gradeable field carries a verdict and no others do. */
export function verdictsMatchCard(fields: readonly CardField[], verdicts: Verdicts): boolean {
	if (fields.length === 0) return false;
	if (Object.keys(verdicts).length !== fields.length) return false;

	return fields.every((field) => isFieldStateValue(verdicts[field.key]));
}

/** One section's progress for one account. */
export type SectionProgress = {
	number: number;
	name: string;
	learned: number;
	unlearned: number;
	untouched: number;
};

/** One Tour as a learner-facing directory row. */
export type TourSummary = {
	alias: string;
	name: string;
};

/** The learner Tours directory: Showable Tours in directory order. */
export type TourListResponse = {
	tours: TourSummary[];
};

/** The Tour study home: the signed-in account, Tour identity and its filled sections. */
export type HomeResponse = {
	account: {
		firstName: string;
	};
	tour: TourSummary;
	sections: SectionProgress[];
	/** How many sections have at least one authored, applicable field. */
	totalSections: number;
};

/** The all-sections list shares the Tour home response shape. */
export type SectionListResponse = HomeResponse;

/** An account as the admin app sees it. Admin rights may be granted by env or in-app. */
export type AdminAccount = {
	telegramId: number;
	displayName: string;
	isAdmin: boolean;
};

export type AdminSessionResponse = {
	account: AdminAccount;
};

/** Which sign-in options the API currently offers to the admin app. */
export type AdminAuthMethodsResponse = {
	/** Telegram OIDC is configured. */
	telegram: boolean;
};

/**
 * A section is `empty` when it has no authored field at all, `complete` when it
 * has authored content and no empty field left, and `partial` otherwise. Fields
 * marked not applicable never count as empty.
 */
export type AdminSectionStatus = 'empty' | 'partial' | 'complete';

export type AdminSectionSummary = {
	number: number;
	name: string;
	topicCount: number;
	authoredFields: number;
	notApplicableFields: number;
	emptyFields: number;
	status: AdminSectionStatus;
};

/** One Tour row in the admin directory, including whether admins edited it. */
export type AdminTourSummary = TourSummary & {
	adminTouched: boolean;
};

export type AdminTourListResponse = {
	tours: AdminTourSummary[];
};

/** One Tour's admin detail: its identity and installed Section summaries. */
export type AdminTourDetailResponse = {
	tour: TourSummary;
	sections: AdminSectionSummary[];
	totalSections: number;
};

/** An account in the admin people list. `isAdmin` includes `ADMIN_IDS` grants. */
export type AdminPerson = {
	telegramId: number;
	displayName: string;
	touchedSections: number;
	isAdmin: boolean;
};

export type AdminPeopleResponse = {
	people: AdminPerson[];
};

/** One field in the section editor, always one of the six canonical keys. */
export type AdminDraftField = CardFieldInput;

/** One ordered Milestone of a Topic in an admin draft. */
export type AdminDraftMilestone = {
	id: number;
	name: string;
	fields: AdminDraftField[];
};

/**
 * One topic in a section's full draft; array order is the route order.
 * Milestone array order is the stored Milestone order. Side is not exposed.
 */
export type AdminDraftTopic = {
	id: number;
	name: string;
	milestones: AdminDraftMilestone[];
};

/** The editor's load response: one section with its ordered topics and Milestones. */
export type AdminSectionDraft = {
	section: { number: number; name: string };
	topics: AdminDraftTopic[];
};

/** The body the editor sends; the section number lives in the URL. */
export type AdminSectionDraftBody = {
	name: string;
	topics: AdminDraftTopic[];
};

/**
 * A save after the 409 asked for a Keep/Reset choice. Omit `resetProgress`
 * until the choice exists; the API refuses to write while progress is affected.
 */
export type AdminSectionSaveBody = AdminSectionDraftBody & {
	resetProgress?: boolean;
};

/** One field whose stored text or not-applicable flag differs from the draft. */
export type AdminFieldDiff = {
	key: FieldKey;
	previousText: string;
	text: string;
	previousNotApplicable: boolean;
	notApplicable: boolean;
};

/** One Milestone whose name, field text or not-applicable flag changed. */
export type AdminMilestoneDiff = {
	id: number;
	previousName: string;
	name: string;
	fields: AdminFieldDiff[];
};

/** One topic whose name or one of its Milestones changed. */
export type AdminTopicDiff = {
	id: number;
	previousName: string;
	name: string;
	milestones: AdminMilestoneDiff[];
};

/** The content diff; order, section and entity renames are reported but not content changes. */
export type AdminSectionDiff = {
	section: { number: number; previousName: string; name: string };
	topics: AdminTopicDiff[];
	reordered: boolean;
};

/** A save preview: the diff plus the progress it would affect if written. */
export type AdminSectionReview = AdminSectionDiff & {
	affectedMilestoneIds: number[];
	affectedLearners: number;
};

/** A refused save. Nothing has been written when this body is returned. */
export type AdminProgressConflict = {
	error: 'progress-affected';
	affectedMilestoneIds: number[];
	affectedLearners: number;
	review: AdminSectionReview;
};

/** A written save, returning the stored draft so the editor can stay open. */
export type AdminSectionSaveResponse = {
	ok: true;
	draft: AdminSectionDraft;
};

/** Dragging sends the section's topic ids in their new route order. */
export type AdminSectionOrderBody = {
	topicIds: number[];
};

/** A reorder is written immediately; the returned draft carries the stored order. */
export type AdminSectionOrderResponse = {
	ok: true;
	draft: AdminSectionDraft;
};

/** One Quiz row in the admin home directory. */
export type AdminQuizSummary = {
	code: string;
	name: string;
	adminTouched: boolean;
};

export type AdminQuizListResponse = {
	quizzes: AdminQuizSummary[];
};

/** Read-only Question row in Quiz detail: Slot positions in order; empty means Slot-less. */
export type AdminQuizQuestionSummary = {
	number: number;
	text: string;
	slots: number[];
};

/** The latest completed Blind Result counters over the currently installed Questions. */
export type AdminQuizBlindResult = {
	right: number;
	failed: number;
	total: number;
};

/** Progress on the current open Blind Run; null when none is open. */
export type AdminQuizOpenBlindRun = {
	answered: number;
	total: number;
};

/** The latest Feedback Run counters over its snapshot Questions; null when none exists. */
export type AdminQuizFeedbackRun = {
	right: number;
	wrong: number;
	total: number;
};

/** One learner row in the Quiz detail roster; stats are always derived on read. */
export type AdminQuizLearnerRow = {
	telegramId: number;
	displayName: string;
	rating: number | null;
	blindResult: AdminQuizBlindResult | null;
	openBlindRun: AdminQuizOpenBlindRun | null;
	feedbackRun: AdminQuizFeedbackRun | null;
};

/** The Quiz overview with its read-only Question list and learner roster. */
export type AdminQuizDetail = {
	quiz: AdminQuizSummary;
	questions: AdminQuizQuestionSummary[];
	roster: AdminQuizLearnerRow[];
};

/** The body that saves a Quiz display name; the Quiz Code lives in the URL. */
export type AdminQuizNameBody = {
	name: string;
};

/** A saved Quiz display name; every save marks the Quiz admin-touched. */
export type AdminQuizNameSaveResponse = {
	ok: true;
	quiz: AdminQuizSummary;
};

/** One editable answer set: a Slot, or the whole answer of a Slot-less Question. */
export type AdminQuizQuestionAnswer = {
	/** Slot position, or null for a Slot-less Question's whole answer. */
	slot: number | null;
	answer: string;
	distractors: string[];
};

/** Read-only Question identity and shape plus its editable answers and Distractors. */
export type AdminQuizQuestionEditor = {
	quizCode: string;
	number: number;
	text: string;
	markers: number[];
	shape: 'slotted' | 'slot-less';
	slotCount: number;
	slots: number[];
	answers: AdminQuizQuestionAnswer[];
};

/** The body that saves one Question's answers and Distractors; no read-only field is accepted. */
export type AdminQuizQuestionSaveBody = {
	answers: AdminQuizQuestionAnswer[];
};

/** A saved Question editor view and how many replies the save reset. */
export type AdminQuizQuestionSaveResponse = {
	ok: true;
	question: AdminQuizQuestionEditor;
	repliesReset: number;
};

/** Right/wrong state of one Slot (or the single whole answer) in a completed result. */
export type AdminQuizAnswerMark = 'right' | 'wrong' | 'unanswered';

/** One Slot's result, or a Slot-less Question's single whole-answer result with a null Slot. */
export type AdminQuizSlotResult = {
	slot: number | null;
	chosenOption: string | null;
	correctAnswer: string;
	mark: AdminQuizAnswerMark;
};

/** One current Question in the latest completed Blind Result. */
export type AdminQuizBlindResultQuestion = {
	number: number;
	text: string;
	status: 'right' | 'wrong' | 'dont-know' | 'unanswered';
	/** The completed run's timestamps are the stored timestamp context for each reply. */
	startedAt: number;
	completedAt: number | null;
	slots: AdminQuizSlotResult[];
};

/** The latest completed Blind Result block over the currently installed Questions. */
export type AdminQuizBlindResultBlock = {
	right: number;
	failed: number;
	total: number;
	rating: number | null;
	startedAt: number;
	completedAt: number | null;
	questions: AdminQuizBlindResultQuestion[];
};

/** One chosen Option in the open Blind Run, without correctness. */
export type AdminQuizOpenChoice = {
	slot: number | null;
	text: string;
};

/** One current Question in the open Blind Run; carries no right/wrong or correct answers. */
export type AdminQuizOpenBlindRunQuestion = {
	number: number;
	text: string;
	status: 'answered' | 'unanswered';
	dontKnow: boolean;
	choices: AdminQuizOpenChoice[];
};

/** The current open Blind Run block; null when no incomplete run exists. */
export type AdminQuizOpenBlindRunBlock = {
	answered: number;
	total: number;
	startedAt: number;
	questions: AdminQuizOpenBlindRunQuestion[];
};

/** One snapshot Question in the latest Feedback Run. */
export type AdminQuizFeedbackQuestion = {
	number: number;
	text: string;
	status: 'right' | 'wrong' | 'unanswered';
	slots: AdminQuizSlotResult[];
};

/** The latest Feedback Run block over its snapshot Questions. */
export type AdminQuizFeedbackRunBlock = {
	right: number;
	wrong: number;
	total: number;
	startedAt: number;
	completedAt: number | null;
	questions: AdminQuizFeedbackQuestion[];
};

/** One learner's Quiz stats detail: three read-only blocks and no attempt history. */
export type AdminQuizLearnerDetail = {
	quiz: AdminQuizSummary;
	learner: {
		telegramId: number;
		displayName: string;
	};
	blindResult: AdminQuizBlindResultBlock | null;
	openBlindRun: AdminQuizOpenBlindRunBlock | null;
	feedbackRun: AdminQuizFeedbackRunBlock | null;
};

/** One row of the admin home Learners table: Telegram id and display name only. */
export type AdminLearnerListRow = {
	telegramId: number;
	displayName: string;
};

/** Every account for the admin home directory. */
export type AdminLearnerListResponse = {
	learners: AdminLearnerListRow[];
};

/** A learner's Blind Run state for one Quiz in the learner summary. */
export type AdminLearnerQuizStatus = 'not-started' | 'open' | 'completed';

/** A learner's Feedback Run state for one Quiz in the learner summary. */
export type AdminLearnerFeedbackStatus = 'none' | 'open' | 'completed';

/** One Quiz row in the learner summary: status, Rating and Feedback status only. */
export type AdminLearnerQuizSummary = {
	code: string;
	name: string;
	status: AdminLearnerQuizStatus;
	rating: number | null;
	feedbackStatus: AdminLearnerFeedbackStatus;
};

/** One learner's cross-Quiz summary for the modal route; no per-Question breakdown. */
export type AdminLearnerSummary = {
	learner: {
		telegramId: number;
		displayName: string;
	};
	quizzes: AdminLearnerQuizSummary[];
};
