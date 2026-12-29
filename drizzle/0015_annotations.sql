CREATE TABLE `annotations` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`deck_file_id` text NOT NULL,
	`page` integer NOT NULL,
	`stroke_id` text NOT NULL,
	`owner_id` text,
	`owner_key` text DEFAULT '' NOT NULL,
	`data` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `annotations_stroke_uq` ON `annotations` (`course_id`,`deck_file_id`,`page`,`owner_key`,`stroke_id`);