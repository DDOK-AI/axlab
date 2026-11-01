ALTER TABLE `users` ADD `consent_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `consent_terms_url` text;--> statement-breakpoint
ALTER TABLE `users` ADD `consent_privacy_url` text;--> statement-breakpoint
ALTER TABLE `users` ADD `consent_min_age` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `consent_version` text;