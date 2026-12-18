-- Load tests (SRS 15.3): concurrent users at three levels (small organization, medium and large enterprise), with
-- the throughput, response times, CPU, memory, storage and recovery time measured; and a scratch table for the
-- database transactions they run (rows are removed by the same transaction).
CREATE TABLE load_runs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NULL,
  seconds INT UNSIGNED NOT NULL,
  hardware_json TEXT NOT NULL,
  levels_json MEDIUMTEXT NOT NULL,
  extra_json TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE load_scratch (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  worker INT UNSIGNED NOT NULL,
  payload VARCHAR(255) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
