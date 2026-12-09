CREATE TABLE `blind_reply_choices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` integer NOT NULL,
	`question_id` integer NOT NULL,
	`slot_id` integer,
	`option_id` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `blind_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`question_id`) REFERENCES `quiz_questions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`slot_id`) REFERENCES `quiz_slots`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`option_id`) REFERENCES `quiz_options`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `blind_reply_choices_slot_unique` ON `blind_reply_choices` (`run_id`,`question_id`,`slot_id`) WHERE "blind_reply_choices"."slot_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `blind_reply_choices_whole_unique` ON `blind_reply_choices` (`run_id`,`question_id`) WHERE "blind_reply_choices"."slot_id" IS NULL;--> statement-breakpoint
CREATE TABLE `blind_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quiz_id` integer NOT NULL,
	`account_id` integer NOT NULL,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`quiz_id`) REFERENCES `quizzes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "blind_runs_status_check" CHECK("blind_runs"."status" IN ('incomplete', 'completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `blind_runs_one_incomplete_unique` ON `blind_runs` (`quiz_id`,`account_id`) WHERE "blind_runs"."status" = 'incomplete';--> statement-breakpoint
CREATE UNIQUE INDEX `blind_runs_one_completed_unique` ON `blind_runs` (`quiz_id`,`account_id`) WHERE "blind_runs"."status" = 'completed';--> statement-breakpoint
CREATE TABLE `feedback_reply_choices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` integer NOT NULL,
	`question_id` integer NOT NULL,
	`slot_id` integer,
	`option_id` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `feedback_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`question_id`) REFERENCES `quiz_questions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`slot_id`) REFERENCES `quiz_slots`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`option_id`) REFERENCES `quiz_options`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_reply_choices_slot_unique` ON `feedback_reply_choices` (`run_id`,`question_id`,`slot_id`) WHERE "feedback_reply_choices"."slot_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_reply_choices_whole_unique` ON `feedback_reply_choices` (`run_id`,`question_id`) WHERE "feedback_reply_choices"."slot_id" IS NULL;--> statement-breakpoint
CREATE TABLE `feedback_run_questions` (
	`run_id` integer NOT NULL,
	`question_id` integer NOT NULL,
	PRIMARY KEY(`run_id`, `question_id`),
	FOREIGN KEY (`run_id`) REFERENCES `feedback_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`question_id`) REFERENCES `quiz_questions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `feedback_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quiz_id` integer NOT NULL,
	`account_id` integer NOT NULL,
	`blind_run_id` integer,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`quiz_id`) REFERENCES `quizzes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blind_run_id`) REFERENCES `blind_runs`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "feedback_runs_status_check" CHECK("feedback_runs"."status" IN ('incomplete', 'completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_runs_quiz_account_unique` ON `feedback_runs` (`quiz_id`,`account_id`);--> statement-breakpoint
CREATE TABLE `quiz_options` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`question_id` integer NOT NULL,
	`slot_id` integer,
	`position` integer NOT NULL,
	`text` text NOT NULL,
	`is_correct` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`question_id`) REFERENCES `quiz_questions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`slot_id`) REFERENCES `quiz_slots`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quiz_options_slot_position_unique` ON `quiz_options` (`slot_id`,`position`) WHERE "quiz_options"."slot_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `quiz_options_question_position_unique` ON `quiz_options` (`question_id`,`position`) WHERE "quiz_options"."slot_id" IS NULL;--> statement-breakpoint
CREATE TABLE `quiz_questions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quiz_id` integer NOT NULL,
	`number` integer NOT NULL,
	`text` text NOT NULL,
	FOREIGN KEY (`quiz_id`) REFERENCES `quizzes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quiz_questions_quiz_number_unique` ON `quiz_questions` (`quiz_id`,`number`);--> statement-breakpoint
CREATE TABLE `quiz_slots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`question_id` integer NOT NULL,
	`position` integer NOT NULL,
	`answer` text NOT NULL,
	FOREIGN KEY (`question_id`) REFERENCES `quiz_questions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quiz_slots_question_position_unique` ON `quiz_slots` (`question_id`,`position`);--> statement-breakpoint
CREATE TABLE `quizzes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quizzes_code_unique` ON `quizzes` (`code`);