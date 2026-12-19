CREATE TABLE `task_checkpoints` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`label` text NOT NULL,
	`created_at` integer NOT NULL,
	`snapshot_commit` text,
	`event_sequence` integer NOT NULL,
	`excluded` text NOT NULL,
	`notes` text,
	CONSTRAINT `fk_task_checkpoints_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `worktree_profile` text;--> statement-breakpoint
ALTER TABLE `task_events` ADD `hidden` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `review_state` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `conversation_origin` text;--> statement-breakpoint
CREATE INDEX `task_checkpoints_task_idx` ON `task_checkpoints` (`task_id`,`created_at`);