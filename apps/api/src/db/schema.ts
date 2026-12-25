import { sql } from 'drizzle-orm';
import {
	check,
	foreignKey,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';
import { FIELD_KEYS, QUIZ_RUN_STATUSES, SIDES } from '@susanin/shared';

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/**
 * A named itinerary under study. The alias is its stable, case-sensitive
 * identity; the display name may change without changing identity.
 * `admin_touched` records that an admin saved Tour content; installation and
 * learner activity never set it.
 */
export const tours = sqliteTable('tours', {
	id: integer('id').primaryKey({ autoIncrement: true }),
	alias: text('alias').notNull().unique(),
	name: text('name').notNull(),
	adminTouched: integer('admin_touched', { mode: 'boolean' }).notNull().default(false)
});

/** A numbered block of one Tour. The number is the route order within its Tour. */
export const sections = sqliteTable(
	'sections',
	{
		tourId: integer('tour_id')
			.notNull()
			.references(() => tours.id, { onDelete: 'cascade' }),
		number: integer('number').notNull(),
		name: text('name').notNull()
	},
	(table) => [primaryKey({ columns: [table.tourId, table.number] })]
);

export const accounts = sqliteTable('accounts', {
	id: integer('id').primaryKey({ autoIncrement: true }),
	telegramId: integer('telegram_id').notNull().unique(),
	displayName: text('display_name').notNull(),
	isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
	createdAt: integer('created_at').notNull()
});

/**
 * One item of a section's commentary at a fixed position in the route.
 * `side` is deprecated: retained for storage and Content compatibility with its
 * accepted values unchanged, but new code must not rely on it.
 */
export const topics = sqliteTable(
	'topics',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		tourId: integer('tour_id').notNull(),
		sectionNumber: integer('section_number').notNull(),
		position: integer('position').notNull(),
		name: text('name').notNull(),
		side: text('side')
	},
	(table) => [
		foreignKey({
			columns: [table.tourId, table.sectionNumber],
			foreignColumns: [sections.tourId, sections.number]
		}).onDelete('cascade'),
		uniqueIndex('topics_tour_section_position_unique').on(
			table.tourId,
			table.sectionNumber,
			table.position
		),
		check('topics_side_check', sql`${table.side} IS NULL OR ${table.side} IN (${list(SIDES)})`)
	]
);

/**
 * A named meaningful period or event owned by one Topic. Array order in Content
 * and Admin drafts is the Milestone order; the stored `position` is that order.
 */
export const milestones = sqliteTable(
	'milestones',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		topicId: integer('topic_id')
			.notNull()
			.references(() => topics.id, { onDelete: 'cascade' }),
		position: integer('position').notNull(),
		name: text('name').notNull()
	},
	(table) => [
		uniqueIndex('milestones_topic_position_unique').on(table.topicId, table.position),
		check(
			'milestones_name_check',
			sql`${table.name} = trim(${table.name}) AND length(${table.name}) BETWEEN 1 AND 200`
		)
	]
);

/**
 * Exactly six rows per milestone, one per field key. `milestones_always_six_fields`
 * and `milestone_fields_never_more_than_six` keep the invariant in the database
 * rather than trusting every caller.
 */
export const milestoneFields = sqliteTable(
	'milestone_fields',
	{
		milestoneId: integer('milestone_id')
			.notNull()
			.references(() => milestones.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		text: text('text').notNull().default(''),
		notApplicable: integer('not_applicable', { mode: 'boolean' }).notNull().default(false)
	},
	(table) => [
		primaryKey({ columns: [table.milestoneId, table.key] }),
		check('milestone_fields_key_check', sql`${table.key} IN (${list(FIELD_KEYS)})`)
	]
);

/** A learner's graded verdict per milestone field. Absence of a row means Untouched. */
export const fieldStates = sqliteTable(
	'field_states',
	{
		accountId: integer('account_id')
			.notNull()
			.references(() => accounts.id, { onDelete: 'cascade' }),
		milestoneId: integer('milestone_id').notNull(),
		fieldKey: text('field_key').notNull(),
		value: text('value').notNull(),
		gradedAt: integer('graded_at').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.accountId, table.milestoneId, table.fieldKey] }),
		foreignKey({
			columns: [table.milestoneId, table.fieldKey],
			foreignColumns: [milestoneFields.milestoneId, milestoneFields.key]
		}).onDelete('cascade'),
		check('field_states_value_check', sql`${table.value} IN ('learned', 'unlearned')`)
	]
);

/** Failed invite-code attempts, used for the 20-per-account-per-hour limit. */
export const inviteAttempts = sqliteTable(
	'invite_attempts',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		telegramId: integer('telegram_id').notNull(),
		attemptedAt: integer('attempted_at').notNull()
	},
	(table) => [index('invite_attempts_lookup').on(table.telegramId, table.attemptedAt)]
);

/**
 * A named question set shared by every learner; the code is its identity.
 * `admin_touched` records that an admin saved a name, answer or Distractor;
 * installation and learner activity never set it.
 */
export const quizzes = sqliteTable('quizzes', {
	id: integer('id').primaryKey({ autoIncrement: true }),
	code: text('code').notNull().unique(),
	name: text('name').notNull(),
	adminTouched: integer('admin_touched', { mode: 'boolean' }).notNull().default(false)
});

/** One numbered item of a Quiz. */
export const quizQuestions = sqliteTable(
	'quiz_questions',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		quizId: integer('quiz_id')
			.notNull()
			.references(() => quizzes.id, { onDelete: 'cascade' }),
		number: integer('number').notNull(),
		text: text('text').notNull()
	},
	(table) => [
		uniqueIndex('quiz_questions_quiz_number_unique').on(table.quizId, table.number)
	]
);

/**
 * A blank in a Question's text. `position` is the marker number: entry 1
 * answers `{1}`. A Slot-less Question has no Slot rows and keeps its four
 * whole-answer Options directly on the Question.
 */
export const quizSlots = sqliteTable(
	'quiz_slots',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		questionId: integer('question_id')
			.notNull()
			.references(() => quizQuestions.id, { onDelete: 'cascade' }),
		position: integer('position').notNull(),
		answer: text('answer').notNull()
	},
	(table) => [uniqueIndex('quiz_slots_question_position_unique').on(table.questionId, table.position)]
);

/**
 * One of four stored Options for a Slot, or for a Slot-less Question when
 * `slotId` is null. Exactly one Option per set is correct; the stored position
 * is assigned at persist and never changes between run reads.
 */
export const quizOptions = sqliteTable(
	'quiz_options',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		questionId: integer('question_id')
			.notNull()
			.references(() => quizQuestions.id, { onDelete: 'cascade' }),
		slotId: integer('slot_id').references(() => quizSlots.id, { onDelete: 'cascade' }),
		position: integer('position').notNull(),
		text: text('text').notNull(),
		isCorrect: integer('is_correct', { mode: 'boolean' }).notNull().default(false)
	},
	(table) => [
		uniqueIndex('quiz_options_slot_position_unique')
			.on(table.slotId, table.position)
			.where(sql`${table.slotId} IS NOT NULL`),
		uniqueIndex('quiz_options_question_position_unique')
			.on(table.questionId, table.position)
			.where(sql`${table.slotId} IS NULL`)
	]
);

/**
 * One pass over every Question of a Quiz with no right/wrong feedback. A
 * learner may have at most one open and one completed Blind Run per Quiz; a
 * retry's first reply deletes the completed one.
 */
export const blindRuns = sqliteTable(
	'blind_runs',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		quizId: integer('quiz_id')
			.notNull()
			.references(() => quizzes.id, { onDelete: 'cascade' }),
		accountId: integer('account_id')
			.notNull()
			.references(() => accounts.id, { onDelete: 'cascade' }),
		status: text('status').notNull(),
		startedAt: integer('started_at').notNull(),
		completedAt: integer('completed_at')
	},
	(table) => [
		check('blind_runs_status_check', sql`${table.status} IN (${list(QUIZ_RUN_STATUSES)})`),
		uniqueIndex('blind_runs_one_incomplete_unique')
			.on(table.quizId, table.accountId)
			.where(sql`${table.status} = 'incomplete'`),
		uniqueIndex('blind_runs_one_completed_unique')
			.on(table.quizId, table.accountId)
			.where(sql`${table.status} = 'completed'`)
	]
);

/** A learner's chosen Option for one Slot (or the whole answer when slotId is null). */
export const blindReplyChoices = sqliteTable(
	'blind_reply_choices',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		runId: integer('run_id')
			.notNull()
			.references(() => blindRuns.id, { onDelete: 'cascade' }),
		questionId: integer('question_id')
			.notNull()
			.references(() => quizQuestions.id, { onDelete: 'cascade' }),
		slotId: integer('slot_id').references(() => quizSlots.id, { onDelete: 'cascade' }),
		optionId: integer('option_id')
			.notNull()
			.references(() => quizOptions.id, { onDelete: 'cascade' })
	},
	(table) => [
		uniqueIndex('blind_reply_choices_slot_unique')
			.on(table.runId, table.questionId, table.slotId)
			.where(sql`${table.slotId} IS NOT NULL`),
		uniqueIndex('blind_reply_choices_whole_unique')
			.on(table.runId, table.questionId)
			.where(sql`${table.slotId} IS NULL`)
	]
);

/**
 * A Question a learner resolved with Don't know instead of choosing an Option.
 * It is a reply: the Question counts as answered and failed until a complete
 * answer replaces the marker or the Question's content resets.
 */
export const blindDontKnows = sqliteTable(
	'blind_dont_knows',
	{
		runId: integer('run_id')
			.notNull()
			.references(() => blindRuns.id, { onDelete: 'cascade' }),
		questionId: integer('question_id')
			.notNull()
			.references(() => quizQuestions.id, { onDelete: 'cascade' })
	},
	(table) => [primaryKey({ columns: [table.runId, table.questionId] })]
);

/**
 * A Feedback Run practices the Questions failed in one Blind Result. A learner
 * has at most one Feedback Run per Quiz at any status; a new pass replaces the
 * old run and its replies.
 */
export const feedbackRuns = sqliteTable(
	'feedback_runs',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		quizId: integer('quiz_id')
			.notNull()
			.references(() => quizzes.id, { onDelete: 'cascade' }),
		accountId: integer('account_id')
			.notNull()
			.references(() => accounts.id, { onDelete: 'cascade' }),
		// The baseline survives as null when a Blind retry replaces the old
		// completed run: Feedback practice must outlive that retry until the new
		// Blind Run completes.
		blindRunId: integer('blind_run_id').references(() => blindRuns.id, {
			onDelete: 'set null'
		}),
		status: text('status').notNull(),
		startedAt: integer('started_at').notNull(),
		completedAt: integer('completed_at')
	},
	(table) => [
		check('feedback_runs_status_check', sql`${table.status} IN (${list(QUIZ_RUN_STATUSES)})`),
		uniqueIndex('feedback_runs_quiz_account_unique').on(table.quizId, table.accountId)
	]
);

/** The failed Question set snapshotted when a Feedback Run starts. */
export const feedbackRunQuestions = sqliteTable(
	'feedback_run_questions',
	{
		runId: integer('run_id')
			.notNull()
			.references(() => feedbackRuns.id, { onDelete: 'cascade' }),
		questionId: integer('question_id')
			.notNull()
			.references(() => quizQuestions.id, { onDelete: 'cascade' })
	},
	(table) => [primaryKey({ columns: [table.runId, table.questionId] })]
);

/** A write-once chosen Option for one Feedback snapshot Question's Slot. */
export const feedbackReplyChoices = sqliteTable(
	'feedback_reply_choices',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		runId: integer('run_id')
			.notNull()
			.references(() => feedbackRuns.id, { onDelete: 'cascade' }),
		questionId: integer('question_id')
			.notNull()
			.references(() => quizQuestions.id, { onDelete: 'cascade' }),
		slotId: integer('slot_id').references(() => quizSlots.id, { onDelete: 'cascade' }),
		optionId: integer('option_id')
			.notNull()
			.references(() => quizOptions.id, { onDelete: 'cascade' })
	},
	(table) => [
		uniqueIndex('feedback_reply_choices_slot_unique')
			.on(table.runId, table.questionId, table.slotId)
			.where(sql`${table.slotId} IS NOT NULL`),
		uniqueIndex('feedback_reply_choices_whole_unique')
			.on(table.runId, table.questionId)
			.where(sql`${table.slotId} IS NULL`)
	]
);
