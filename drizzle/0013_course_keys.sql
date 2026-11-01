CREATE TABLE `course_keys` (
	`course_id` text PRIMARY KEY NOT NULL,
	`key_enc` text NOT NULL,
	`last4` text NOT NULL,
	`saved_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `learner_keys` (
	`course_id` text NOT NULL,
	`user_id` text NOT NULL,
	`key_enc` text NOT NULL,
	`hash` text NOT NULL,
	`last4` text NOT NULL,
	`limit_usd` real NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`issued_at` integer NOT NULL,
	PRIMARY KEY(`course_id`, `user_id`),
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
