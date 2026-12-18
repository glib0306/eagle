-- Row access (user permissions): limits a user to the business rows whose column has one of the allowed values,
-- e.g. company = ACME. Several values of one column are alternatives; tables (comma list) narrows where it applies.

CREATE TABLE user_row_access (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL,
  column_name VARCHAR(64) NOT NULL,
  value VARCHAR(191) NOT NULL,
  tables TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_user_row_access (username, column_name, value),
  KEY ix_user_row_access_user (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
