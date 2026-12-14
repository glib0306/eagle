-- Model registry: prediction models trained on BizDB tables by the local Python 3.7 worker (built-in models or model
-- plugins with their own bundled libraries), with numbered versions, their evaluation, and the deployed version
-- that activities and the API call. Additive only.

CREATE TABLE ml_models (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description VARCHAR(2000) NULL,
  algorithm VARCHAR(80) NOT NULL,
  spec MEDIUMTEXT NOT NULL,
  deployed_version INT UNSIGNED NULL,
  deployed_at DATETIME(3) NULL,
  deployed_by VARCHAR(64) NULL,
  predict_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  last_predicted_at DATETIME(3) NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ml_models_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE ml_model_versions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  model_code VARCHAR(64) NOT NULL,
  version INT UNSIGNED NOT NULL,
  status VARCHAR(16) NOT NULL,
  algorithm VARCHAR(80) NOT NULL,
  spec MEDIUMTEXT NOT NULL,
  metrics TEXT NULL,
  artifact LONGTEXT NULL,
  train_rows INT UNSIGNED NULL,
  test_rows INT UNSIGNED NULL,
  skipped_rows INT UNSIGNED NULL,
  error VARCHAR(2000) NULL,
  python VARCHAR(64) NULL,
  trained_by VARCHAR(64) NULL,
  started_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL,
  UNIQUE KEY uq_ml_model_versions (model_code, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
