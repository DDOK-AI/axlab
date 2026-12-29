CREATE TABLE `course_runpod` (
	`course_id` text PRIMARY KEY NOT NULL,
	`image` text NOT NULL,
	`gpu_types` text DEFAULT '[]' NOT NULL,
	`cloud_type` text DEFAULT 'SECURE' NOT NULL,
	`disk_gb` integer NOT NULL,
	`persistence` text DEFAULT 'none' NOT NULL,
	`s3_endpoint` text,
	`s3_bucket` text,
	`s3_region` text,
	`s3_access_key_id` text,
	`s3_secret_enc` text,
	`s3_secret_last4` text,
	`s3_prefix` text,
	`volume_data_center_id` text,
	`volume_size_gb` integer,
	`idle_minutes` integer NOT NULL,
	`budget_usd` real NOT NULL,
	`max_pods` integer NOT NULL,
	`max_hours` integer NOT NULL,
	`self_start` integer DEFAULT false NOT NULL,
	`started` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `runpod_pods` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`user_id` text NOT NULL,
	`pod_id` text,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`image` text NOT NULL,
	`gpu_type` text,
	`cost_per_hr` real DEFAULT 0 NOT NULL,
	`secret_enc` text NOT NULL,
	`volume_id` text,
	`started_at` integer NOT NULL,
	`last_activity_at` integer NOT NULL,
	`stopped_at` integer,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `runpod_pods_course_user_idx` ON `runpod_pods` (`course_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `runpod_pods_pod_idx` ON `runpod_pods` (`pod_id`);--> statement-breakpoint
CREATE TABLE `runpod_volumes` (
	`course_id` text NOT NULL,
	`user_id` text NOT NULL,
	`volume_id` text NOT NULL,
	`data_center_id` text NOT NULL,
	`size_gb` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`course_id`, `user_id`),
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_course_keys` (
	`course_id` text NOT NULL,
	`provider` text DEFAULT 'openrouter' NOT NULL,
	`key_enc` text NOT NULL,
	`last4` text NOT NULL,
	`saved_at` integer NOT NULL,
	`account_id` text,
	PRIMARY KEY(`course_id`, `provider`),
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_course_keys`("course_id", "provider", "key_enc", "last4", "saved_at", "account_id") SELECT "course_id", 'openrouter', "key_enc", "last4", "saved_at", NULL FROM `course_keys`;--> statement-breakpoint
DROP TABLE `course_keys`;--> statement-breakpoint
ALTER TABLE `__new_course_keys` RENAME TO `course_keys`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `courses` ADD `lab_backend` text DEFAULT 'client' NOT NULL;