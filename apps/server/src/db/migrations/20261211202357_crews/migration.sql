CREATE TABLE `crew_items` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`worker_id` text,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`reply` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	CONSTRAINT `fk_crew_items_task_id_crews_task_id_fk` FOREIGN KEY (`task_id`) REFERENCES `crews`(`task_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_crew_items_worker_id_crew_workers_id_fk` FOREIGN KEY (`worker_id`) REFERENCES `crew_workers`(`id`) ON DELETE SET NULL,
	CONSTRAINT "crew_items_kind_valid" CHECK("kind" IN ('done', 'in_progress', 'answer', 'question'))
);
--> statement-breakpoint
CREATE TABLE `crew_messages` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`text` text NOT NULL,
	`targets` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_crew_messages_task_id_crews_task_id_fk` FOREIGN KEY (`task_id`) REFERENCES `crews`(`task_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `crew_results` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`worker_id` text,
	`round` integer NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_crew_results_task_id_crews_task_id_fk` FOREIGN KEY (`task_id`) REFERENCES `crews`(`task_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_crew_results_worker_id_crew_workers_id_fk` FOREIGN KEY (`worker_id`) REFERENCES `crew_workers`(`id`) ON DELETE SET NULL,
	CONSTRAINT "crew_results_kind_valid" CHECK("kind" IN ('triage', 'verdict', 'finding', 'proposal', 'vote', 'score', 'lane_plan'))
);
--> statement-breakpoint
CREATE TABLE `crew_workers` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`role` text NOT NULL,
	`label` text NOT NULL,
	`agent_id` text NOT NULL,
	`model` text,
	`reasoning_effort` text,
	`lens` text,
	`status` text NOT NULL,
	`assignment` text NOT NULL,
	`session_id` text,
	`cwd` text,
	`error` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cached_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real,
	`context_used` integer,
	`context_size` integer,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`ended_at` integer,
	CONSTRAINT `fk_crew_workers_task_id_crews_task_id_fk` FOREIGN KEY (`task_id`) REFERENCES `crews`(`task_id`) ON DELETE CASCADE,
	CONSTRAINT "crew_workers_role_valid" CHECK("role" IN ('orchestrator', 'builder', 'verifier', 'reviewer', 'lane', 'candidate', 'seat', 'juror')),
	CONSTRAINT "crew_workers_status_valid" CHECK("status" IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'blocked'))
);
--> statement-breakpoint
CREATE TABLE `crews` (
	`task_id` text PRIMARY KEY,
	`pattern` text NOT NULL,
	`workflow` text NOT NULL,
	`stage` text NOT NULL,
	`round` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`user_request` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_crews_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE CASCADE,
	CONSTRAINT "crews_pattern_valid" CHECK("pattern" IN ('single', 'builder-verifier', 'lanes', 'best-of-n', 'council', 'super-team')),
	CONSTRAINT "crews_status_valid" CHECK("status" IN ('running', 'waiting', 'complete', 'blocked', 'cancelled', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `crew_items_task_idx` ON `crew_items` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `crew_messages_task_idx` ON `crew_messages` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `crew_results_task_idx` ON `crew_results` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `crew_workers_task_idx` ON `crew_workers` (`task_id`,`created_at`);