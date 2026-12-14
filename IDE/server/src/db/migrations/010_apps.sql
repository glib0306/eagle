-- Eagle App Runtime (phase 2). Additive only.
-- app_devices: every browser, Windows exe or Android apk that keeps an application's data offline, for the
--   administrator's sync monitoring (last snapshot, last upload, changes sent, conflicts).
-- app_sync_changes: each offline change applied once: a change re-sent after a lost reply gets the stored result.

CREATE TABLE app_devices (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id VARCHAR(64) NOT NULL,
  app_code VARCHAR(100) NOT NULL,
  username VARCHAR(64) NOT NULL,
  platform VARCHAR(20) NOT NULL DEFAULT 'web',
  runtime_version VARCHAR(20) NULL,
  app_version INT NULL,
  last_snapshot_at DATETIME(3) NULL,
  last_push_at DATETIME(3) NULL,
  changes_applied INT UNSIGNED NOT NULL DEFAULT 0,
  changes_conflict INT UNSIGNED NOT NULL DEFAULT 0,
  changes_rejected INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_app_device (device_id, app_code, username),
  KEY ix_app_device_app (app_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE app_sync_changes (
  change_id VARCHAR(64) NOT NULL PRIMARY KEY,
  app_code VARCHAR(100) NOT NULL,
  device_id VARCHAR(64) NOT NULL,
  username VARCHAR(64) NOT NULL,
  table_name VARCHAR(64) NOT NULL,
  op VARCHAR(10) NOT NULL,
  status VARCHAR(10) NOT NULL,
  result TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_app_sync_app (app_code, created_at),
  KEY ix_app_sync_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
