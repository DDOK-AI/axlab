CREATE TABLE `course_materials` (
	`course_id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`storage_path` text,
	`sha256` text NOT NULL,
	`size` integer NOT NULL,
	`file_count` integer NOT NULL,
	`uploaded_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
