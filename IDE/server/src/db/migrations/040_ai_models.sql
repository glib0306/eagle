-- Local AI model management (SRS 10.1): models registered or imported on this site, with versions, settings and
-- one default; and the local inference log (SRS 10.4), kept for a configurable number of days.
CREATE TABLE ai_models (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  version VARCHAR(32) NOT NULL DEFAULT '1',
  name VARCHAR(128) NOT NULL,
  purpose VARCHAR(16) NOT NULL DEFAULT 'chat',
  endpoint VARCHAR(300) NOT NULL DEFAULT '',
  server_model VARCHAR(120) NOT NULL DEFAULT '',
  file_name VARCHAR(255) NULL,
  file_size BIGINT UNSIGNED NULL,
  file_sha256 CHAR(64) NULL,
  params_json TEXT NULL,
  notes VARCHAR(500) NOT NULL DEFAULT '',
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  last_test_at DATETIME(3) NULL,
  last_test_ok TINYINT(1) NULL,
  last_test_ms INT UNSIGNED NULL,
  last_test_error VARCHAR(500) NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY ux_ai_models_version (code, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE ai_inference_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  model_id INT UNSIGNED NULL,
  model_label VARCHAR(200) NOT NULL DEFAULT '',
  username VARCHAR(64) NULL,
  purpose VARCHAR(32) NOT NULL DEFAULT 'chat',
  ok TINYINT(1) NOT NULL DEFAULT 1,
  error VARCHAR(500) NULL,
  ms INT UNSIGNED NOT NULL DEFAULT 0,
  prompt_chars INT UNSIGNED NOT NULL DEFAULT 0,
  answer_chars INT UNSIGNED NOT NULL DEFAULT 0,
  prompt_tokens INT UNSIGNED NULL,
  answer_tokens INT UNSIGNED NULL,
  prompt_text MEDIUMTEXT NULL,
  answer_text MEDIUMTEXT NULL,
  KEY ix_ai_log_time (created_at),
  KEY ix_ai_log_model (model_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
