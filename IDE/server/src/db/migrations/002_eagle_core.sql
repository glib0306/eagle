-- Eagle core: Business Projects, Packages, Activities, Scripts, Workflows, Events and the ECU execution store.

CREATE TABLE business_projects (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  version VARCHAR(32) NOT NULL DEFAULT '1.0.0',
  status VARCHAR(16) NOT NULL DEFAULT 'stopped',
  deployed_at DATETIME(3) NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_projects_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE business_packages (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  version VARCHAR(32) NOT NULL,
  description TEXT NULL,
  project_code VARCHAR(100) NULL,
  status VARCHAR(16) NOT NULL,
  checksum CHAR(64) NOT NULL,
  dependencies TEXT NULL,
  manifest LONGTEXT NOT NULL,
  content LONGTEXT NOT NULL,
  size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  source VARCHAR(16) NOT NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  installed_at DATETIME(3) NULL,
  installed_by VARCHAR(64) NULL,
  UNIQUE KEY uq_packages_name_version (name, version),
  KEY ix_packages_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE package_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  package_id INT UNSIGNED NOT NULL,
  action VARCHAR(16) NOT NULL,
  from_version VARCHAR(32) NULL,
  to_version VARCHAR(32) NULL,
  username VARCHAR(64) NULL,
  details TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_ph_package (package_id),
  CONSTRAINT fk_ph_package FOREIGN KEY (package_id) REFERENCES business_packages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE business_scripts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  language VARCHAR(16) NOT NULL DEFAULT 'javascript',
  source LONGTEXT NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  timeout_ms INT UNSIGNED NULL,
  project_id INT UNSIGNED NULL,
  package_id INT UNSIGNED NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_scripts_code (code),
  KEY ix_scripts_project (project_id),
  KEY ix_scripts_package (package_id),
  CONSTRAINT fk_scripts_project FOREIGN KEY (project_id) REFERENCES business_projects (id) ON DELETE SET NULL,
  CONSTRAINT fk_scripts_package FOREIGN KEY (package_id) REFERENCES business_packages (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE business_workflows (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  definition LONGTEXT NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  timeout_ms INT UNSIGNED NULL,
  project_id INT UNSIGNED NULL,
  package_id INT UNSIGNED NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_workflows_code (code),
  KEY ix_workflows_project (project_id),
  KEY ix_workflows_package (package_id),
  CONSTRAINT fk_workflows_project FOREIGN KEY (project_id) REFERENCES business_projects (id) ON DELETE SET NULL,
  CONSTRAINT fk_workflows_package FOREIGN KEY (package_id) REFERENCES business_packages (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE business_activities (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  activity_type VARCHAR(16) NOT NULL,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  handler VARCHAR(100) NULL,
  script_id INT UNSIGNED NULL,
  workflow_id INT UNSIGNED NULL,
  input_args TEXT NULL,
  output_args TEXT NULL,
  config TEXT NULL,
  required_permission VARCHAR(64) NULL,
  timeout_ms INT UNSIGNED NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  project_id INT UNSIGNED NULL,
  package_id INT UNSIGNED NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_activities_code (code),
  KEY ix_activities_domain (domain),
  KEY ix_activities_project (project_id),
  KEY ix_activities_package (package_id),
  CONSTRAINT fk_activities_script FOREIGN KEY (script_id) REFERENCES business_scripts (id),
  CONSTRAINT fk_activities_workflow FOREIGN KEY (workflow_id) REFERENCES business_workflows (id),
  CONSTRAINT fk_activities_project FOREIGN KEY (project_id) REFERENCES business_projects (id) ON DELETE SET NULL,
  CONSTRAINT fk_activities_package FOREIGN KEY (package_id) REFERENCES business_packages (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE business_events (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  is_system TINYINT(1) NOT NULL DEFAULT 0,
  payload_schema TEXT NULL,
  project_id INT UNSIGNED NULL,
  package_id INT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_events_code (code),
  CONSTRAINT fk_events_project FOREIGN KEY (project_id) REFERENCES business_projects (id) ON DELETE SET NULL,
  CONSTRAINT fk_events_package FOREIGN KEY (package_id) REFERENCES business_packages (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE event_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_uid VARCHAR(100) NOT NULL,
  event_code VARCHAR(100) NOT NULL,
  source VARCHAR(64) NOT NULL,
  correlation_id VARCHAR(100) NULL,
  payload TEXT NULL,
  triggered_count INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_event_uid (event_uid),
  KEY ix_event_code_time (event_code, created_at),
  KEY ix_event_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE ecu_triggers (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(191) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  schedule_expr VARCHAR(100) NULL,
  event_code VARCHAR(100) NULL,
  filter_expr VARCHAR(1000) NULL,
  target_type VARCHAR(16) NOT NULL,
  target_code VARCHAR(100) NOT NULL,
  input TEXT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  owner_user_id INT UNSIGNED NOT NULL,
  last_fired_at DATETIME(3) NULL,
  next_fire_at DATETIME(3) NULL,
  fire_count INT UNSIGNED NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_triggers_kind (kind, is_enabled),
  KEY ix_triggers_event (event_code),
  CONSTRAINT fk_triggers_owner FOREIGN KEY (owner_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE executions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  exec_type VARCHAR(16) NOT NULL,
  target_id INT UNSIGNED NOT NULL,
  target_code VARCHAR(100) NOT NULL,
  target_name VARCHAR(191) NOT NULL,
  target_version INT UNSIGNED NOT NULL DEFAULT 1,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  status VARCHAR(16) NOT NULL,
  progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
  priority TINYINT NOT NULL DEFAULT 0,
  input LONGTEXT NULL,
  output LONGTEXT NULL,
  state LONGTEXT NULL,
  error TEXT NULL,
  trigger_type VARCHAR(16) NOT NULL,
  trigger_id INT UNSIGNED NULL,
  trigger_depth TINYINT UNSIGNED NOT NULL DEFAULT 0,
  idempotency_key VARCHAR(191) NULL,
  correlation_id VARCHAR(100) NULL,
  parent_id BIGINT UNSIGNED NULL,
  attempt TINYINT UNSIGNED NOT NULL DEFAULT 1,
  timeout_ms INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NULL,
  username VARCHAR(64) NULL,
  queued_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  started_at DATETIME(3) NULL,
  finished_at DATETIME(3) NULL,
  duration_ms INT UNSIGNED NULL,
  UNIQUE KEY uq_exec_idempotency (idempotency_key),
  KEY ix_exec_status (status, priority, id),
  KEY ix_exec_queued (queued_at),
  KEY ix_exec_target (exec_type, target_code),
  KEY ix_exec_parent (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE execution_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  execution_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL,
  level VARCHAR(8) NOT NULL,
  step VARCHAR(100) NULL,
  message TEXT NOT NULL,
  KEY ix_el_exec (execution_id, id),
  KEY ix_el_time (created_at),
  CONSTRAINT fk_el_exec FOREIGN KEY (execution_id) REFERENCES executions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
