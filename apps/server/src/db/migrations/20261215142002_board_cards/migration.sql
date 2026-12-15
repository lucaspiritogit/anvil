CREATE TABLE `board_cards` (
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
	CONSTRAINT "board_cards_status_valid" CHECK("status" IN ('backlog', 'todo')),
	CONSTRAINT "board_cards_priority_valid" CHECK("priority" IN ('none', 'urgent', 'high', 'medium', 'low'))
);
--> statement-breakpoint
CREATE INDEX `board_cards_workspace_created_idx` ON `board_cards` (`workspace_id`,`created_at`);