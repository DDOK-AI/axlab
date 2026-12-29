ALTER TABLE `course_runpod` ADD `community_fallback` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `course_runpod` ADD `schedule` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `course_runpod` ADD `schedule_active` text;--> statement-breakpoint
ALTER TABLE `course_runpod` ADD `lab_origin` text;--> statement-breakpoint
ALTER TABLE `runpod_pods` DROP COLUMN `secret_enc`;