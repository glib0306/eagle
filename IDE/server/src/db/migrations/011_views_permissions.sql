-- Data model views, package permissions and runtime table names. Rows are kept.
-- rt_devices / rt_sync_changes: the runtime's own tables leave the app_ prefix, which belongs to data model tables
--   (business data reached through /api/data and applications), so they can never be read or changed as business data.
-- permissions.package_name: permissions a package declares (contents.setup.permissions); NULL for system permissions.
-- datamodel_views: views declared in data models (app_<name>), with the definition last applied.

RENAME TABLE app_devices TO rt_devices, app_sync_changes TO rt_sync_changes;

ALTER TABLE permissions ADD COLUMN package_name VARCHAR(191) NULL AFTER description;

CREATE TABLE datamodel_views (
  view_name VARCHAR(64) NOT NULL PRIMARY KEY,
  label VARCHAR(255) NULL,
  key_columns VARCHAR(500) NULL,
  sha256 CHAR(64) NOT NULL,
  model_code VARCHAR(100) NULL,
  applied_at DATETIME(3) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
