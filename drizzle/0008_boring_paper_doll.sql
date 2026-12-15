CREATE TABLE `commercial_sync` (
	`message_id` text PRIMARY KEY NOT NULL,
	`issue_key` text NOT NULL,
	`space_key` text NOT NULL,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`error` text
);
--> statement-breakpoint
ALTER TABLE `leads_cache` ADD `commercial_status` text;--> statement-breakpoint
ALTER TABLE `leads_cache` ADD `jira_updated_at` text;