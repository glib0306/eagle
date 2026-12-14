-- Version history of Business Activities, Business Scripts and Workflows: every create and update keeps
-- a snapshot, so the Eagle IIMS IDE can show, compare and restore earlier versions.

CREATE TABLE catalog_versions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(16) NOT NULL,
  item_id INT UNSIGNED NOT NULL,
  code VARCHAR(100) NOT NULL,
  version INT UNSIGNED NOT NULL,
  content MEDIUMTEXT NOT NULL,
  changed_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_catalog_versions (kind, item_id, version),
  KEY ix_catalog_versions_code (kind, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
