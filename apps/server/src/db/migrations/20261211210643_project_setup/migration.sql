ALTER TABLE `projects` ADD `setup_command` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `auto_setup` integer DEFAULT true NOT NULL;