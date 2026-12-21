CREATE TABLE `tours` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`alias` text NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tours_alias_unique` ON `tours` (`alias`);--> statement-breakpoint
INSERT INTO `tours` (`alias`, `name`)
SELECT 'HARTCO-2026', 'HARTCO-2026'
WHERE EXISTS (SELECT 1 FROM `sections`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sections` (
	`tour_id` integer NOT NULL,
	`number` integer NOT NULL,
	`name` text NOT NULL,
	PRIMARY KEY(`tour_id`, `number`),
	FOREIGN KEY (`tour_id`) REFERENCES `tours`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_sections` ("tour_id", "number", "name")
SELECT (SELECT "id" FROM `tours` WHERE "alias" = 'HARTCO-2026'), "number", "name"
FROM `sections`;--> statement-breakpoint
DROP TABLE `sections`;--> statement-breakpoint
ALTER TABLE `__new_sections` RENAME TO `sections`;--> statement-breakpoint
CREATE TABLE `__new_topics` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`tour_id` integer NOT NULL,
	`section_number` integer NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`side` text,
	FOREIGN KEY (`tour_id`,`section_number`) REFERENCES `sections`(`tour_id`,`number`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "topics_side_check" CHECK("side" IS NULL OR "side" IN ('left', 'supplementary', 'right'))
);
--> statement-breakpoint
INSERT INTO `__new_topics` ("id", "tour_id", "section_number", "position", "name", "side")
SELECT t."id", s."tour_id", t."section_number", t."position", t."name", t."side"
FROM `topics` t
JOIN `sections` s ON s."number" = t."section_number";--> statement-breakpoint
DROP TRIGGER `topic_fields_never_deleted`;--> statement-breakpoint
DROP TABLE `topics`;--> statement-breakpoint
ALTER TABLE `__new_topics` RENAME TO `topics`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `topics_tour_section_position_unique` ON `topics` (`tour_id`,`section_number`,`position`);--> statement-breakpoint
CREATE TRIGGER `topics_always_six_fields` AFTER INSERT ON `topics`
BEGIN
	INSERT INTO `topic_fields` (`topic_id`, `key`) VALUES
		(NEW.`id`, 'what'),
		(NEW.`id`, 'when'),
		(NEW.`id`, 'where'),
		(NEW.`id`, 'why'),
		(NEW.`id`, 'who'),
		(NEW.`id`, 'how');
END;--> statement-breakpoint
CREATE TRIGGER `topic_fields_never_deleted` BEFORE DELETE ON `topic_fields`
WHEN EXISTS (SELECT 1 FROM `topics` WHERE `id` = OLD.`topic_id`)
BEGIN
	SELECT RAISE(ABORT, 'a topic always has exactly six fields');
END;