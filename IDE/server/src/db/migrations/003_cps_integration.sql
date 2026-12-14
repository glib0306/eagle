-- CPS devices, gateways, I/O channels, measurements, device events, commands and external integrations.

CREATE TABLE cps_gateways (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  host VARCHAR(191) NULL,
  location VARCHAR(191) NULL,
  description TEXT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_gateways_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_devices (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  device_type VARCHAR(16) NOT NULL,
  protocol VARCHAR(16) NOT NULL,
  host VARCHAR(191) NULL,
  port INT UNSIGNED NULL,
  unit_id INT UNSIGNED NULL,
  gateway_id INT UNSIGNED NULL,
  location VARCHAR(191) NULL,
  description TEXT NULL,
  config TEXT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  status VARCHAR(16) NOT NULL DEFAULT 'offline',
  status_message VARCHAR(255) NULL,
  last_seen_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_devices_code (code),
  KEY ix_devices_gateway (gateway_id),
  CONSTRAINT fk_devices_gateway FOREIGN KEY (gateway_id) REFERENCES cps_gateways (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_channels (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  direction VARCHAR(8) NOT NULL DEFAULT 'in',
  data_type VARCHAR(16) NOT NULL DEFAULT 'float',
  address VARCHAR(64) NULL,
  scale DOUBLE NOT NULL DEFAULT 1,
  offset_value DOUBLE NOT NULL DEFAULT 0,
  unit VARCHAR(32) NULL,
  low_limit DOUBLE NULL,
  high_limit DOUBLE NULL,
  min_value DOUBLE NULL,
  max_value DOUBLE NULL,
  last_value DOUBLE NULL,
  last_quality VARCHAR(16) NULL,
  last_ts DATETIME(3) NULL,
  alarm_state VARCHAR(8) NOT NULL DEFAULT 'normal',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_channels_device_code (device_id, code),
  CONSTRAINT fk_channels_device FOREIGN KEY (device_id) REFERENCES cps_devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_measurements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  channel_id INT UNSIGNED NOT NULL,
  ts DATETIME(3) NOT NULL,
  value DOUBLE NULL,
  quality VARCHAR(16) NOT NULL,
  KEY ix_meas_channel_ts (channel_id, ts),
  KEY ix_meas_ts (ts),
  CONSTRAINT fk_meas_channel FOREIGN KEY (channel_id) REFERENCES cps_channels (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_device_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NULL,
  device_code VARCHAR(64) NOT NULL,
  channel_code VARCHAR(64) NULL,
  severity VARCHAR(8) NOT NULL,
  event_type VARCHAR(32) NOT NULL,
  message VARCHAR(500) NOT NULL,
  value DOUBLE NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_de_time (created_at),
  KEY ix_de_device_time (device_id, created_at),
  CONSTRAINT fk_de_device FOREIGN KEY (device_id) REFERENCES cps_devices (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_commands (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  channel_id INT UNSIGNED NOT NULL,
  requested_value DOUBLE NOT NULL,
  verified_value DOUBLE NULL,
  status VARCHAR(16) NOT NULL,
  reason VARCHAR(500) NULL,
  error VARCHAR(500) NULL,
  user_id INT UNSIGNED NULL,
  username VARCHAR(64) NULL,
  execution_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at DATETIME(3) NULL,
  KEY ix_cmd_time (created_at),
  KEY ix_cmd_device (device_id, created_at),
  CONSTRAINT fk_cmd_device FOREIGN KEY (device_id) REFERENCES cps_devices (id) ON DELETE CASCADE,
  CONSTRAINT fk_cmd_channel FOREIGN KEY (channel_id) REFERENCES cps_channels (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE integrations (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  endpoint VARCHAR(500) NOT NULL,
  description TEXT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  status VARCHAR(16) NOT NULL DEFAULT 'unknown',
  last_check_at DATETIME(3) NULL,
  last_error VARCHAR(500) NULL,
  latency_ms INT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_integrations_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
