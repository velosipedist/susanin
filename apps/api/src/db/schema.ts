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

/** The five cohorts. Every account belongs to exactly one, once onboarding is complete. */
export const groups = sqliteTable('groups', {
	name: text('name').primaryKey()
});

/** A numbered block of the tour. The number is the route order. */
export const sections = sqliteTable('sections', {
	number: integer('number').primaryKey(),
	name: text('name').notNull()
});

/**
 * A section belongs to at most one group. The unique index on `section_number`
 * is the whole rule; a group simply holds many sections.
 */
export const groupSections = sqliteTable(
	'group_sections',
	{
		groupName: text('group_name')
			.notNull()
			.references(() => groups.name, { onDelete: 'cascade' }),
		sectionNumber: integer('section_number')
			.notNull()
			.references(() => sections.number, { onDelete: 'cascade' })
	},
	(table) => [
		primaryKey({ columns: [table.groupName, table.sectionNumber] }),
		uniqueIndex('group_sections_section_unique').on(table.sectionNumber)
	]
);

export const accounts = sqliteTable('accounts', {
	id: integer('id').primaryKey({ autoIncrement: true }),
	telegramId: integer('telegram_id').notNull().unique(),
	displayName: text('display_name').notNull(),
	groupName: text('group_name').references(() => groups.name),
	isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
	createdAt: integer('created_at').notNull()
});

/** One item of a section's commentary at a fixed position in the route. */
export const topics = sqliteTable(
	'topics',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		sectionNumber: integer('section_number')
			.notNull()
			.references(() => sections.number, { onDelete: 'cascade' }),
		position: integer('position').notNull(),
		name: text('name').notNull(),
		side: text('side')
	},
	(table) => [
		uniqueIndex('topics_section_position_unique').on(table.sectionNumber, table.position),
		check('topics_side_check', sql`${table.side} IS NULL OR ${table.side} IN (${list(SIDES)})`)
	]
);

/**
 * Exactly six rows per topic, one per field key. `topics_always_six_fields` and
 * `topic_fields_never_more_than_six` keep the invariant in the database rather
 * than trusting every caller.
 */
export const topicFields = sqliteTable(
	'topic_fields',
	{
		topicId: integer('topic_id')
			.notNull()
			.references(() => topics.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		text: text('text').notNull().default(''),
		notApplicable: integer('not_applicable', { mode: 'boolean' }).notNull().default(false)
	},
	(table) => [
		primaryKey({ columns: [table.topicId, table.key] }),
		check('topic_fields_key_check', sql`${table.key} IN (${list(FIELD_KEYS)})`)
	]
);

/** A learner's graded verdict per field. Absence of a row means Untouched. */
export const fieldStates = sqliteTable(
	'field_states',
	{
		accountId: integer('account_id')
			.notNull()
			.references(() => accounts.id, { onDelete: 'cascade' }),
		topicId: integer('topic_id').notNull(),
		fieldKey: text('field_key').notNull(),
		value: text('value').notNull(),
		gradedAt: integer('graded_at').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.accountId, table.topicId, table.fieldKey] }),
		foreignKey({
			columns: [table.topicId, table.fieldKey],
			foreignColumns: [topicFields.topicId, topicFields.key]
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
