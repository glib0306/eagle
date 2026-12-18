-- Scheduled reports (SRS RPT): a report of a project runs on a cron schedule as its owner (that user's row access),
-- the Excel or CSV file is saved in Documents and the recipients get an inbox message.

CREATE TABLE report_schedules (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  resource_id INT UNSIGNED NOT NULL,
  schedule VARCHAR(100) NOT NULL,
  format VARCHAR(8) NOT NULL DEFAULT 'xlsx',
  params TEXT NULL,
  folder_id INT UNSIGNED NULL,
  recipients TEXT NULL,
  run_as VARCHAR(64) NOT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  next_run_at DATETIME(3) NULL,
  last_run_at DATETIME(3) NULL,
  last_status VARCHAR(16) NULL,
  last_error TEXT NULL,
  last_document_id INT UNSIGNED NULL,
  last_rows INT UNSIGNED NULL,
  runs INT UNSIGNED NOT NULL DEFAULT 0,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_report_schedules_name (name),
  KEY ix_report_schedules_due (is_enabled, next_run_at),
  CONSTRAINT fk_report_schedules_resource FOREIGN KEY (resource_id) REFERENCES business_resources (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
