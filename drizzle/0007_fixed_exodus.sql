ALTER TABLE `devices` ADD `registered_ip` text;--> statement-breakpoint
CREATE INDEX `devices_unpaired_ip_idx` ON `devices` (`registered_ip`,`paired_at`);