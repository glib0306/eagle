-- Full and incremental backups (an incremental one holds the tables changed since its parent), encryption, and the
-- schema version and table checksums each backup was made at.

ALTER TABLE backups
  ADD COLUMN kind VARCHAR(12) NOT NULL DEFAULT 'full',
  ADD COLUMN base_id INT UNSIGNED NULL,
  ADD COLUMN parent_id INT UNSIGNED NULL,
  ADD COLUMN encrypted TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN schema_version INT NULL,
  ADD COLUMN tables_json MEDIUMTEXT NULL,
  ADD COLUMN changed_tables MEDIUMTEXT NULL,
  ADD KEY ix_backups_base (base_id);
