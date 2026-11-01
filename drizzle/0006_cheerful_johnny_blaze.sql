CREATE TABLE `device_seats` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`user_id` text NOT NULL,
	`course_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `device_seats_open_device_uq` ON `device_seats` (`device_id`) WHERE ended_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `device_seats_open_user_uq` ON `device_seats` (`user_id`) WHERE ended_at IS NULL;--> statement-breakpoint
CREATE INDEX `device_seats_course_idx` ON `device_seats` (`course_id`,`ended_at`);--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`hostname` text DEFAULT '' NOT NULL,
	`os` text DEFAULT '' NOT NULL,
	`ide` text NOT NULL,
	`token_hash` text NOT NULL,
	`pair_code_hash` text,
	`pair_code_expires_at` integer,
	`paired_at` integer,
	`created_at` integer NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `devices_token_hash_unique` ON `devices` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `devices_pair_code_hash_unique` ON `devices` (`pair_code_hash`);--> statement-breakpoint
CREATE INDEX `devices_unpaired_idx` ON `devices` (`paired_at`,`created_at`);