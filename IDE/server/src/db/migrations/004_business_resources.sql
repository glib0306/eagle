-- Business resources designed in the Eagle IIMS IDE and stored in BizDB: Business Interfaces (forms, pages),
-- reports, data models, API definitions, maps, spreadsheets and I/O configurations.
-- Each change keeps the previous content in business_resource_versions.
-- Tables created from data models live in BizDB with the app_ prefix, apart from the system tables.

CREATE TABLE business_resources (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  domain VARCHAR(16) NOT NULL DEFAULT 'common',
  project_id INT UNSIGNED NULL,
  package_id INT UNSIGNED NULL,
  content MEDIUMTEXT NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  applied_version INT UNSIGNED NULL,
  applied_at DATETIME(3) NULL,
  created_by VARCHAR(64) NULL,
  updated_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_resources_kind_code (kind, code),
  KEY ix_resources_project (project_id),
  KEY ix_resources_package (package_id),
  CONSTRAINT fk_resources_project FOREIGN KEY (project_id) REFERENCES business_projects (id) ON DELETE SET NULL,
  CONSTRAINT fk_resources_package FOREIGN KEY (package_id) REFERENCES business_packages (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE business_resource_versions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  resource_id INT UNSIGNED NOT NULL,
  version INT UNSIGNED NOT NULL,
  content MEDIUMTEXT NOT NULL,
  changed_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_resource_versions (resource_id, version),
  CONSTRAINT fk_resource_versions FOREIGN KEY (resource_id) REFERENCES business_resources (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
