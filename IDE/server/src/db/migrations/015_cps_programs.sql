-- CPS programs (resource kind "cpsconfig") made active on this server: history rules, alarm rules and control loops,
-- run by the CPS service. Alarms have a lifecycle (raised, acknowledged, cleared) and escalate; control loops keep a
-- log of what they did and why, and manual overrides and the emergency stop survive a restart. Additive only.

CREATE TABLE cps_programs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  version INT UNSIGNED NOT NULL,
  content MEDIUMTEXT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  activated_by_id INT UNSIGNED NULL,
  activated_by VARCHAR(64) NULL,
  activated_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_cps_programs_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_alarms (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  program_code VARCHAR(64) NOT NULL,
  rule_id VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  device_code VARCHAR(64) NOT NULL,
  channel_code VARCHAR(64) NOT NULL,
  level VARCHAR(4) NOT NULL,
  severity VARCHAR(16) NOT NULL,
  value DOUBLE NULL,
  limit_value DOUBLE NULL,
  peak_value DOUBLE NULL,
  state VARCHAR(8) NOT NULL DEFAULT 'active',
  require_ack TINYINT(1) NOT NULL DEFAULT 1,
  raised_at DATETIME(3) NOT NULL,
  cleared_at DATETIME(3) NULL,
  acked_by VARCHAR(64) NULL,
  acked_at DATETIME(3) NULL,
  ack_note VARCHAR(500) NULL,
  escalation_step INT UNSIGNED NOT NULL DEFAULT 0,
  KEY ix_cps_alarms_open (state, acked_at),
  KEY ix_cps_alarms_rule (program_code, rule_id),
  KEY ix_cps_alarms_time (raised_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_control_state (
  program_code VARCHAR(64) NOT NULL,
  control_id VARCHAR(64) NOT NULL,
  override_value DOUBLE NULL,
  override_until DATETIME(3) NULL,
  override_by VARCHAR(64) NULL,
  override_reason VARCHAR(500) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (program_code, control_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE cps_control_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  program_code VARCHAR(64) NOT NULL,
  control_id VARCHAR(64) NOT NULL,
  action VARCHAR(16) NOT NULL,
  value DOUBLE NULL,
  message VARCHAR(500) NULL,
  username VARCHAR(64) NULL,
  command_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_cps_control_log (program_code, control_id, created_at),
  KEY ix_cps_control_log_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Channel addresses of MQTT, HTTP and serial devices ("state/topic > command/topic", "/api/path#json.key") need more room.
ALTER TABLE cps_channels MODIFY address VARCHAR(255) NULL;
