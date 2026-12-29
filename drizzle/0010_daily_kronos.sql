CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`actor_user_id` text,
	`actor_label` text NOT NULL,
	`actor_kind` text NOT NULL,
	`ip` text,
	`course_id` text,
	`action` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text,
	`summary` text NOT NULL,
	`meta` text
);
--> statement-breakpoint
CREATE INDEX `audit_events_course_at_idx` ON `audit_events` (`course_id`,`at`);--> statement-breakpoint
CREATE INDEX `audit_events_at_idx` ON `audit_events` (`at`);--> statement-breakpoint
ALTER TABLE `users` ADD `is_owner` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `users` SET `is_owner` = 1 WHERE `id` = (SELECT `id` FROM `users` WHERE `account_kind` = 'instructor' AND coalesce(`is_anonymous`, 0) = 0 ORDER BY `created_at` ASC, `id` ASC LIMIT 1);
