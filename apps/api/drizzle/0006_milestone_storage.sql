ALTER TABLE `tours` ADD `admin_touched` integer DEFAULT false NOT NULL;--> statement-breakpoint
DROP TRIGGER `topics_always_six_fields`;--> statement-breakpoint
DROP TRIGGER `topic_fields_never_more_than_six`;--> statement-breakpoint
DROP TRIGGER `topic_fields_never_deleted`;--> statement-breakpoint
CREATE TABLE `milestones` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`topic_id` integer NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "milestones_name_check" CHECK("name" = trim("name") AND length("name") BETWEEN 1 AND 200)
);--> statement-breakpoint
CREATE UNIQUE INDEX `milestones_topic_position_unique` ON `milestones` (`topic_id`,`position`);--> statement-breakpoint
CREATE TABLE `milestone_fields` (
	`milestone_id` integer NOT NULL,
	`key` text NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`not_applicable` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`milestone_id`, `key`),
	FOREIGN KEY (`milestone_id`) REFERENCES `milestones`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "milestone_fields_key_check" CHECK("key" IN ('what', 'when', 'where', 'why', 'who', 'how'))
);--> statement-breakpoint
CREATE TRIGGER `milestones_always_six_fields` AFTER INSERT ON `milestones`
BEGIN
	INSERT INTO `milestone_fields` (`milestone_id`, `key`) VALUES
		(NEW.`id`, 'what'),
		(NEW.`id`, 'when'),
		(NEW.`id`, 'where'),
		(NEW.`id`, 'why'),
		(NEW.`id`, 'who'),
		(NEW.`id`, 'how');
END;--> statement-breakpoint
CREATE TRIGGER `milestone_fields_never_more_than_six` BEFORE INSERT ON `milestone_fields`
WHEN (SELECT count(*) FROM `milestone_fields` WHERE `milestone_id` = NEW.`milestone_id`) >= 6
BEGIN
	SELECT RAISE(ABORT, 'a milestone always has exactly six fields');
END;--> statement-breakpoint
CREATE TRIGGER `milestone_fields_never_deleted` BEFORE DELETE ON `milestone_fields`
WHEN EXISTS (SELECT 1 FROM `milestones` WHERE `id` = OLD.`milestone_id`)
BEGIN
	SELECT RAISE(ABORT, 'a milestone always has exactly six fields');
END;--> statement-breakpoint
INSERT INTO `milestones` (`topic_id`, `position`, `name`)
SELECT `id`, 1, 'Overview' FROM `topics`;--> statement-breakpoint
UPDATE `milestone_fields`
SET `text` = (
	SELECT `tf`.`text` FROM `topic_fields` `tf`
	JOIN `milestones` `m` ON `m`.`topic_id` = `tf`.`topic_id`
	WHERE `m`.`id` = `milestone_fields`.`milestone_id` AND `tf`.`key` = `milestone_fields`.`key`
),
`not_applicable` = (
	SELECT `tf`.`not_applicable` FROM `topic_fields` `tf`
	JOIN `milestones` `m` ON `m`.`topic_id` = `tf`.`topic_id`
	WHERE `m`.`id` = `milestone_fields`.`milestone_id` AND `tf`.`key` = `milestone_fields`.`key`
);--> statement-breakpoint
CREATE TABLE `__new_field_states` (
	`account_id` integer NOT NULL,
	`milestone_id` integer NOT NULL,
	`field_key` text NOT NULL,
	`value` text NOT NULL,
	`graded_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `milestone_id`, `field_key`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`milestone_id`,`field_key`) REFERENCES `milestone_fields`(`milestone_id`,`key`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "field_states_value_check" CHECK("value" IN ('learned', 'unlearned'))
);--> statement-breakpoint
INSERT INTO `__new_field_states` (`account_id`, `milestone_id`, `field_key`, `value`, `graded_at`)
SELECT `fs`.`account_id`, `m`.`id`, `fs`.`field_key`, `fs`.`value`, `fs`.`graded_at`
FROM `field_states` `fs`
JOIN `milestones` `m` ON `m`.`topic_id` = `fs`.`topic_id`;--> statement-breakpoint
DROP TABLE `field_states`;--> statement-breakpoint
ALTER TABLE `__new_field_states` RENAME TO `field_states`;--> statement-breakpoint
DROP TABLE `topic_fields`;
