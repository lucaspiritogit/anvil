CREATE TABLE `task_conversations` (
	`task_id` text PRIMARY KEY,
	`routing` text,
	`handoff` text,
	CONSTRAINT `fk_task_conversations_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE CASCADE
);
