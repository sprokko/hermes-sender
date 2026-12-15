ALTER TABLE `send_log` ADD `body` text;--> statement-breakpoint
ALTER TABLE `send_log` ADD `finalization_pending` integer DEFAULT false NOT NULL;