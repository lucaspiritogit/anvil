CREATE TABLE `designs` (
	`id` text PRIMARY KEY,
	`workspace_id` text NOT NULL,
	`project_id` text,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_designs_workspace_id_workspaces_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `fk_designs_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `designs_workspace_idx` ON `designs` (`workspace_id`);