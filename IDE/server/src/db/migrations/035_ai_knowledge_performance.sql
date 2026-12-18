-- AI knowledge base: documents a user approved for AI answers are indexed (SRS 10.2).
ALTER TABLE documents ADD COLUMN ai_approved TINYINT(1) NOT NULL DEFAULT 0 AFTER content_text;

-- Performance (SRS 6.2): timings reported by the App Runtime and the package manager, and the saved checks.
CREATE TABLE perf_samples (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL,
  ref VARCHAR(191) NOT NULL DEFAULT '',
  ms INT UNSIGNED NOT NULL,
  username VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_perf_samples (kind, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE perf_runs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NULL,
  ok TINYINT(1) NOT NULL DEFAULT 0,
  hardware_json TEXT NOT NULL,
  workload_json TEXT NOT NULL,
  results_json TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_perf_runs (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
