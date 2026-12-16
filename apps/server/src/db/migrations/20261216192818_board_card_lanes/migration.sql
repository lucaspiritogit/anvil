PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_board_cards` (
	`id` text PRIMARY KEY,
	`workspace_id` text NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`priority` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_board_cards_workspace_id_workspaces_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_board_cards_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT "board_cards_status_valid" CHECK("status" IN ('backlog', 'todo', 'in-review', 'done', 'canceled')),
	CONSTRAINT "board_cards_priority_valid" CHECK("priority" IN ('none', 'urgent', 'high', 'medium', 'low'))
);
--> statement-breakpoint
INSERT INTO `__new_board_cards`(`id`, `workspace_id`, `project_id`, `title`, `description`, `status`, `priority`, `created_at`) SELECT `id`, `workspace_id`, `project_id`, `title`, `description`, `status`, `priority`, `created_at` FROM `board_cards`;--> statement-breakpoint
DROP TABLE `board_cards`;--> statement-breakpoint
ALTER TABLE `__new_board_cards` RENAME TO `board_cards`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `board_cards_workspace_created_idx` ON `board_cards` (`workspace_id`,`created_at`);