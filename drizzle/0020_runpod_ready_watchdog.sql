ALTER TABLE `runpod_pods` ADD `ready_at` integer;--> statement-breakpoint
ALTER TABLE `runpod_pods` ADD `stop_reason` text;--> statement-breakpoint
ALTER TABLE `runpod_pods` ADD `attempt` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runpod_pods` ADD `lab_origin` text;--> statement-breakpoint
UPDATE `course_runpod` SET `cloud_type` = 'SECURE' WHERE `cloud_type` <> 'SECURE';