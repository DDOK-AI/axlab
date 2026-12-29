CREATE TABLE `runpod_orphan_volumes` (
	`volume_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`data_center_id` text NOT NULL,
	`size_gb` integer NOT NULL,
	`course_id` text,
	`user_id` text,
	`key_course_id` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL
);
