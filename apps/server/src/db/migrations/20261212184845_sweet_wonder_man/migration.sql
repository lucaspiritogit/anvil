CREATE TABLE `task_turn_usage` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`worker_id` text,
	`agent_id` text NOT NULL,
	`model` text,
	`started_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cached_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real,
	CONSTRAINT `fk_task_turn_usage_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `task_turn_usage_task_idx` ON `task_turn_usage` (`task_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `task_turn_usage_started_idx` ON `task_turn_usage` (`started_at`);