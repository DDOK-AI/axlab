CREATE TABLE `runpod_pyproject` (
	`course_id` text PRIMARY KEY NOT NULL,
	`pyproject` text NOT NULL,
	`uv_lock` text,
	`sha256` text NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
