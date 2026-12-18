-- Devices that keep applications offline can be approved and revoked (CLI-001 device registration).
ALTER TABLE rt_devices ADD COLUMN status VARCHAR(12) NOT NULL DEFAULT 'active' AFTER platform;
ALTER TABLE rt_devices ADD COLUMN status_by VARCHAR(64) NULL AFTER status;
ALTER TABLE rt_devices ADD COLUMN status_at DATETIME(3) NULL AFTER status_by;

-- Migration history of data models (DB-001.5): every apply, what it ran, its backup and the outcome.
CREATE TABLE datamodel_migrations (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  resource_id INT UNSIGNED NOT NULL,
  model_code VARCHAR(100) NOT NULL,
  version INT UNSIGNED NOT NULL,
  status VARCHAR(12) NOT NULL,
  statements MEDIUMTEXT NULL,
  changes TEXT NULL,
  warnings TEXT NULL,
  error TEXT NULL,
  backup_file VARCHAR(191) NULL,
  username VARCHAR(64) NULL,
  duration_ms INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_dm_migrations (resource_id, id),
  KEY ix_dm_migrations_code (model_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
