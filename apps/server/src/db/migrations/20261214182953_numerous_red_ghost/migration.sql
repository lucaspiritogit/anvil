ALTER TABLE `crews` ADD `notes` text;--> statement-breakpoint
ALTER TABLE `crews` ADD `notes_updated_at` integer;--> statement-breakpoint
ALTER TABLE `crews` ADD `router_turns` integer DEFAULT 0 NOT NULL;