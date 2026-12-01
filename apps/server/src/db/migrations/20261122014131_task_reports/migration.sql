CREATE TABLE `task_reports` (
	`task_id` text PRIMARY KEY,
	`after_sequence` integer DEFAULT 0 NOT NULL,
	`summary` text,
	`reported_at` integer,
	CONSTRAINT `fk_task_reports_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE CASCADE
);
