-- Offline clients (retired by 012, renamed by 019): registered clients and every item they synchronized.
-- An item's unique id makes a repeated synchronization (after a network failure) safe: an item already applied
-- is answered as a duplicate instead of being applied twice. Additive only.

CREATE TABLE eaglelet_devices (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id VARCHAR(64) NOT NULL,
  name VARCHAR(191) NULL,
  version VARCHAR(32) NULL,
  contract VARCHAR(32) NULL,
  last_user VARCHAR(64) NULL,
  last_ip VARCHAR(64) NULL,
  registered_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_sync_at DATETIME(3) NULL,
  items_applied INT UNSIGNED NOT NULL DEFAULT 0,
  items_conflicts INT UNSIGNED NOT NULL DEFAULT 0,
  items_rejected INT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY uq_eaglelet_device (device_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE eaglelet_sync_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  uid VARCHAR(80) NOT NULL,
  device_id VARCHAR(64) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  category VARCHAR(16) NULL,
  table_name VARCHAR(64) NULL,
  op VARCHAR(8) NOT NULL,
  record_key VARCHAR(255) NULL,
  status VARCHAR(16) NOT NULL,
  message VARCHAR(500) NULL,
  new_key VARCHAR(255) NULL,
  payload MEDIUMTEXT NULL,
  username VARCHAR(64) NULL,
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_eaglelet_item (uid),
  KEY ix_eaglelet_item_device (device_id, received_at),
  KEY ix_eaglelet_item_kind (kind, received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
