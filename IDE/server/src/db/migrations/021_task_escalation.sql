-- SLA escalation of work tasks (workflow task node escalateMinutes / escalateTo): an open task still not done at
-- escalate_at goes to escalate_to (or stays with its assignee) with high priority, once (escalated_at).

ALTER TABLE work_tasks
  ADD COLUMN escalate_at DATETIME(3) NULL AFTER due_at,
  ADD COLUMN escalate_to VARCHAR(100) NULL AFTER escalate_at,
  ADD COLUMN escalated_at DATETIME(3) NULL AFTER escalate_to,
  ADD KEY ix_work_tasks_escalate (status, escalate_at);
