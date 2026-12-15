ALTER TABLE `tasks` ADD `session_notes` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `session_turns` integer DEFAULT 0 NOT NULL;