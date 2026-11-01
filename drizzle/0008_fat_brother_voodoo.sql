CREATE TABLE `lab_ports` (
	`port` integer PRIMARY KEY NOT NULL,
	`lab_id` text NOT NULL,
	`claimed_at` integer NOT NULL,
	`released_at` integer
);
--> statement-breakpoint
CREATE INDEX `lab_ports_lab_idx` ON `lab_ports` (`lab_id`);