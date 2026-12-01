UPDATE `issues` SET `status` = 'complete', `completed_at` = COALESCE(`completed_at`, CAST(strftime('%s', 'now') AS INTEGER) * 1000) WHERE `status` = 'review';--> statement-breakpoint
UPDATE `task_executions` SET `state` = json_set(`state`, '$.phase', 'working', '$.currentIssueId', json('null')) WHERE json_extract(`state`, '$.phase') = 'reviewing';
