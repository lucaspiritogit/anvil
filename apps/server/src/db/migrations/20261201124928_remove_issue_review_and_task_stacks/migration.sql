PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_tasks` (
	`id` text PRIMARY KEY,
	`review_policy` text DEFAULT 'review_each_issue' NOT NULL,
	`checkout_mode` text DEFAULT 'worktree' NOT NULL,
	`start_base` text,
	`workspace_id` text DEFAULT 'default' NOT NULL,
	`project_id` text,
	`agent_id` text NOT NULL,
	`agent_label` text NOT NULL,
	`model` text,
	`prompt` text NOT NULL,
	`title` text NOT NULL,
	`title_pending` integer,
	`cwd` text NOT NULL,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`working_time_ms` integer DEFAULT 0 NOT NULL,
	`working_started_at` integer,
	`reviewed_at` integer,
	`settled_at` integer,
	`exit_code` integer,
	`error` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cached_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real,
	`delivery_status` text DEFAULT 'unavailable' NOT NULL,
	`merge_conflict` text,
	`expected_files` text,
	`review_paths` text,
	`base_branch` text,
	`branch_name` text,
	`base_commit` text,
	`head_commit` text,
	`pushed_commit` text,
	`shipped_commit` text,
	`shipped_head` text,
	`checks` text,
	`prompt_queue` text,
	`files_changed` integer DEFAULT 0 NOT NULL,
	`additions` integer DEFAULT 0 NOT NULL,
	`deletions` integer DEFAULT 0 NOT NULL,
	`delivery_error` text,
	`context_used` integer,
	`context_size` integer,
	`context_compaction_error` text,
	`session_id` text,
	CONSTRAINT `tasks_workspace_id_workspaces_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `tasks_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT "tasks_review_policy_valid" CHECK("review_policy" IN ('review_each_issue', 'review_at_task_end')),
	CONSTRAINT "tasks_checkout_mode_valid" CHECK("checkout_mode" IN ('worktree', 'local')),
	CONSTRAINT "tasks_status_valid" CHECK("status" IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
	CONSTRAINT "tasks_delivery_status_valid" CHECK("delivery_status" IN ('preparing', 'working', 'finalizing', 'did_not_commit', 'reviewable', 'merge_conflict', 'approved', 'no_changes', 'agent_failed', 'failed', 'unavailable'))
);
--> statement-breakpoint
INSERT INTO `__new_tasks`(`id`, `review_policy`, `checkout_mode`, `start_base`, `workspace_id`, `project_id`, `agent_id`, `agent_label`, `model`, `prompt`, `title`, `title_pending`, `cwd`, `status`, `started_at`, `ended_at`, `working_time_ms`, `working_started_at`, `reviewed_at`, `settled_at`, `exit_code`, `error`, `input_tokens`, `output_tokens`, `cached_tokens`, `total_tokens`, `cost_usd`, `delivery_status`, `merge_conflict`, `expected_files`, `review_paths`, `base_branch`, `branch_name`, `base_commit`, `head_commit`, `pushed_commit`, `shipped_commit`, `shipped_head`, `checks`, `prompt_queue`, `files_changed`, `additions`, `deletions`, `delivery_error`, `context_used`, `context_size`, `context_compaction_error`, `session_id`) SELECT `id`, `review_policy`, `checkout_mode`, `start_base`, `workspace_id`, `project_id`, `agent_id`, `agent_label`, `model`, `prompt`, `title`, `title_pending`, `cwd`, `status`, `started_at`, `ended_at`, `working_time_ms`, `working_started_at`, `reviewed_at`, `settled_at`, `exit_code`, `error`, `input_tokens`, `output_tokens`, `cached_tokens`, `total_tokens`, `cost_usd`, `delivery_status`, `merge_conflict`, `expected_files`, `review_paths`, `base_branch`, `branch_name`, `base_commit`, `head_commit`, `pushed_commit`, `shipped_commit`, `shipped_head`, `checks`, `prompt_queue`, `files_changed`, `additions`, `deletions`, `delivery_error`, `context_used`, `context_size`, `context_compaction_error`, `session_id` FROM `tasks`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_issues` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT,
	`id` text NOT NULL UNIQUE,
	`parent_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`expected_files` text,
	`checklist` text NOT NULL,
	`validation` text NOT NULL,
	`labels` text NOT NULL,
	`priority` text NOT NULL,
	`status` text NOT NULL,
	`started_at` integer,
	`completed_at` integer,
	`base_commit` text,
	`head_commit` text,
	CONSTRAINT `issues_parent_id_parent_issues_id_fk` FOREIGN KEY (`parent_id`) REFERENCES `parent_issues`(`id`) ON DELETE CASCADE,
	CONSTRAINT "issues_priority_valid" CHECK("priority" IN ('urgent', 'high', 'medium', 'low')),
	CONSTRAINT "issues_status_valid" CHECK("status" IN ('queued', 'working', 'blocked', 'complete'))
);
--> statement-breakpoint
INSERT INTO `__new_issues`(`sequence`, `id`, `parent_id`, `title`, `description`, `expected_files`, `checklist`, `validation`, `labels`, `priority`, `status`, `started_at`, `completed_at`, `base_commit`, `head_commit`) SELECT `sequence`, `id`, `parent_id`, `title`, `description`, `expected_files`, `checklist`, `validation`, `labels`, `priority`, `status`, `started_at`, `completed_at`, `base_commit`, `head_commit` FROM `issues`;--> statement-breakpoint
DROP TABLE `issues`;--> statement-breakpoint
ALTER TABLE `__new_issues` RENAME TO `issues`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
DROP INDEX IF EXISTS `tasks_parent_idx`;--> statement-breakpoint
CREATE INDEX `tasks_workspace_started_idx` ON `tasks` (`workspace_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `tasks_project_started_idx` ON `tasks` (`project_id`,`started_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_workspace_ownership_unique` ON `tasks` (`workspace_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_ownership_unique` ON `tasks` (`workspace_id`,`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `issues_parent_sequence_idx` ON `issues` (`parent_id`,`sequence`);