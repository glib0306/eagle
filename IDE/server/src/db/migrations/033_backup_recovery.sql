-- Backup and recovery (core/backup.js): the settings of Eagle Engine with each backup (never the secrets), and the
-- history of restores and test restores.

-- busy_tables: tables that changed while the backup ran (live data such as device values): their content is the dump's
-- snapshot, so a test restore cannot compare them with the checksums taken before it.
ALTER TABLE backups ADD COLUMN config_json MEDIUMTEXT NULL, ADD COLUMN busy_tables TEXT NULL;

CREATE TABLE backup_recoveries (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(16) NOT NULL,
  file_name VARCHAR(191) NOT NULL,
  applied TEXT NULL,
  status VARCHAR(16) NOT NULL,
  details TEXT NULL,
  error TEXT NULL,
  username VARCHAR(64) NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at DATETIME(3) NULL,
  duration_ms INT UNSIGNED NULL,
  KEY ix_backup_recoveries_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
