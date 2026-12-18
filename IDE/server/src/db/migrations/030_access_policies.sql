-- Attribute-based access and organisation isolation (security/abac.js): rows of business tables limited by an
-- attribute of the user (enterprise, unit and the units below it, position, employee number, user name).

CREATE TABLE access_policies (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  description TEXT NULL,
  roles TEXT NULL,
  tables TEXT NULL,
  column_name VARCHAR(64) NOT NULL,
  attribute VARCHAR(20) NOT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(64) NULL,
  updated_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_access_policies_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
