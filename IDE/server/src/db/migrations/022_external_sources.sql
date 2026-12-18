-- External local databases (MySQL / MariaDB on this site): their tables are read as ext:<code>.<table> by reports,
-- dashboards, data.query, scripts and the handler external.query. Passwords are encrypted with the installation key.

CREATE TABLE external_sources (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(191) NOT NULL,
  kind VARCHAR(16) NOT NULL DEFAULT 'mysql',
  host VARCHAR(191) NOT NULL,
  port INT UNSIGNED NOT NULL DEFAULT 3306,
  database_name VARCHAR(64) NOT NULL,
  username VARCHAR(64) NOT NULL,
  password_enc TEXT NULL,
  tables_allowed TEXT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(64) NULL,
  updated_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_external_sources_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
