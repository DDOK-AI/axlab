CREATE TABLE `course_env` (
	`course_id` text NOT NULL,
	`name` text NOT NULL,
	`value_enc` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`course_id`, `name`),
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `courses` ADD `practice_preset` text DEFAULT 'base' NOT NULL;--> statement-breakpoint
ALTER TABLE `courses` ADD `practice_extra` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `courses` ADD `openai_compat` integer DEFAULT false NOT NULL;