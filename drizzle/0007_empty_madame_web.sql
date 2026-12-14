CREATE TABLE `webhook_email_events` (
	`webhook_id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `webhook_outbox` (
	`webhook_id` text NOT NULL,
	`event_id` integer NOT NULL,
	`body` text NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`next_at` integer NOT NULL,
	PRIMARY KEY(`webhook_id`, `event_id`)
);
--> statement-breakpoint
ALTER TABLE `leads_cache` ADD `jira_excerpt` text;--> statement-breakpoint
ALTER TABLE `queue` ADD `retry_at` text;--> statement-breakpoint
ALTER TABLE `send_log` ADD `subject` text;