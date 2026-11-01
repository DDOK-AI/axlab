ALTER TABLE `quiz_attempts` ADD `forced` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `quiz_attempts_open_idx` ON `quiz_attempts` (`submitted_at`);