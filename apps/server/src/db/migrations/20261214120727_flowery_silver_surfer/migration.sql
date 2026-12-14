CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY,
	`task_id` text NOT NULL,
	`worker_id` text,
	`issue_id` text,
	`agent_id` text NOT NULL,
	`status` text NOT NULL,
	`outcome` text,
	`session_id` text,
	`resumed_session_id` text,
	`accepted` integer DEFAULT false NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`restarts` integer DEFAULT 0 NOT NULL,
	`retry_at` integer,
	`error` text,
	`started_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`ended_at` integer,
	CONSTRAINT `fk_agent_runs_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE CASCADE,
	CONSTRAINT "agent_runs_status_valid" CHECK("status" IN ('running', 'retrying', 'succeeded', 'failed', 'cancelled', 'interrupted')),
	CONSTRAINT "agent_runs_outcome_valid" CHECK("outcome" IN ('completed', 'agent_failed', 'start_failed', 'user_stopped', 'retried', 'retry_exhausted', 'shutdown', 'crashed', 'resumed', 'restart_limit', 'not_resumable'))
);
--> statement-breakpoint
CREATE INDEX `agent_runs_task_idx` ON `agent_runs` (`task_id`,`worker_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `agent_runs_status_idx` ON `agent_runs` (`status`);