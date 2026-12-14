-- Business operator work (Eagle App Runtime): work tasks assigned by processes, events or managers
-- (activities to execute and approvals), user messages, favorite activities, and the workspace module
-- of a Business Activity. Additive only: one new nullable column on business_activities.

ALTER TABLE business_activities ADD COLUMN module VARCHAR(64) NULL AFTER domain;

-- A task asks a user (or every user of a role) to execute a Business Activity or to approve something.
-- Tasks created by a workflow 'task' node keep the waiting execution and node, so completing the task
-- resumes the workflow with the result.
CREATE TABLE work_tasks (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  task_no VARCHAR(32) NOT NULL,
  kind VARCHAR(16) NOT NULL DEFAULT 'activity',
  title VARCHAR(191) NOT NULL,
  description TEXT NULL,
  activity_code VARCHAR(100) NULL,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  input TEXT NULL,
  priority VARCHAR(8) NOT NULL DEFAULT 'normal',
  assignee_user_id INT UNSIGNED NULL,
  assignee_role VARCHAR(64) NULL,
  source_type VARCHAR(16) NOT NULL DEFAULT 'user',
  source_ref VARCHAR(191) NULL,
  wait_execution_id BIGINT UNSIGNED NULL,
  wait_node VARCHAR(64) NULL,
  run_execution_id BIGINT UNSIGNED NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  decision VARCHAR(16) NULL,
  comment TEXT NULL,
  output TEXT NULL,
  due_at DATETIME(3) NULL,
  created_by VARCHAR(64) NULL,
  claimed_by VARCHAR(64) NULL,
  completed_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  started_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_work_tasks_no (task_no),
  KEY ix_work_tasks_user (assignee_user_id, status),
  KEY ix_work_tasks_role (assignee_role, status),
  KEY ix_work_tasks_wait (wait_execution_id),
  KEY ix_work_tasks_run (run_execution_id),
  CONSTRAINT fk_work_tasks_user FOREIGN KEY (assignee_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Personal messages: system notices, activity results, process / task notices and messages between users.
CREATE TABLE user_messages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  category VARCHAR(16) NOT NULL DEFAULT 'system',
  title VARCHAR(191) NOT NULL,
  body TEXT NULL,
  data TEXT NULL,
  sender VARCHAR(64) NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  is_starred TINYINT(1) NOT NULL DEFAULT 0,
  is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_user_messages_user (user_id, is_deleted, created_at),
  CONSTRAINT fk_user_messages_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE user_favorites (
  user_id INT UNSIGNED NOT NULL,
  activity_code VARCHAR(100) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, activity_code),
  CONSTRAINT fk_user_favorites_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
