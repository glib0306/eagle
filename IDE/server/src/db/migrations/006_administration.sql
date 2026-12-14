-- Administration (Eagle IIMS IDE › Administer): enterprises, organization structure, personnel, business registrations,
-- ERP / MES configuration, CPS device groups and role activation. Additive only: no existing table or row is changed
-- except two new columns with safe defaults (roles.is_active = 1, cps_devices.group_id = NULL).

CREATE TABLE enterprises (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(191) NOT NULL,
  short_name VARCHAR(64) NULL,
  enterprise_type VARCHAR(32) NOT NULL DEFAULT 'general',
  industry VARCHAR(128) NULL,
  contact_person VARCHAR(128) NULL,
  phone VARCHAR(64) NULL,
  email VARCHAR(191) NULL,
  address VARCHAR(255) NULL,
  description TEXT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  registered_on DATE NULL,
  license_no VARCHAR(64) NULL,
  license_from DATE NULL,
  license_to DATE NULL,
  user_capacity INT UNSIGNED NULL,
  erp_enabled TINYINT(1) NOT NULL DEFAULT 1,
  mes_enabled TINYINT(1) NOT NULL DEFAULT 1,
  cps_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_enterprises_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Organization tree of an enterprise: organizations, divisions, departments and teams in one table.
CREATE TABLE org_units (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  enterprise_id INT UNSIGNED NOT NULL,
  parent_id INT UNSIGNED NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  unit_type VARCHAR(16) NOT NULL DEFAULT 'department',
  manager VARCHAR(128) NULL,
  description TEXT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_org_units_code (enterprise_id, code),
  KEY ix_org_units_parent (parent_id),
  CONSTRAINT fk_org_units_enterprise FOREIGN KEY (enterprise_id) REFERENCES enterprises (id),
  CONSTRAINT fk_org_units_parent FOREIGN KEY (parent_id) REFERENCES org_units (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE positions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  enterprise_id INT UNSIGNED NOT NULL,
  org_unit_id INT UNSIGNED NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_positions_code (enterprise_id, code),
  CONSTRAINT fk_positions_enterprise FOREIGN KEY (enterprise_id) REFERENCES enterprises (id),
  CONSTRAINT fk_positions_unit FOREIGN KEY (org_unit_id) REFERENCES org_units (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Personnel (employees). A person may be linked to one user account; accounts stay in the users table.
CREATE TABLE personnel (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  enterprise_id INT UNSIGNED NOT NULL,
  employee_no VARCHAR(32) NOT NULL,
  full_name VARCHAR(128) NOT NULL,
  org_unit_id INT UNSIGNED NULL,
  position_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NULL,
  employment_type VARCHAR(16) NOT NULL DEFAULT 'full-time',
  hire_date DATE NULL,
  phone VARCHAR(64) NULL,
  email VARCHAR(191) NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  notes TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_personnel_no (enterprise_id, employee_no),
  UNIQUE KEY uq_personnel_user (user_id),
  KEY ix_personnel_unit (org_unit_id),
  CONSTRAINT fk_personnel_enterprise FOREIGN KEY (enterprise_id) REFERENCES enterprises (id),
  CONSTRAINT fk_personnel_unit FOREIGN KEY (org_unit_id) REFERENCES org_units (id) ON DELETE SET NULL,
  CONSTRAINT fk_personnel_position FOREIGN KEY (position_id) REFERENCES positions (id) ON DELETE SET NULL,
  CONSTRAINT fk_personnel_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Registered business applications (ERP, MES, CPS ...): modules, configuration, allowed roles and the
-- business project that implements them. Suspending or disabling a registration stops that project.
CREATE TABLE business_registrations (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(191) NOT NULL,
  category VARCHAR(16) NOT NULL DEFAULT 'common',
  version VARCHAR(32) NOT NULL DEFAULT '1.0.0',
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  description TEXT NULL,
  enterprise_id INT UNSIGNED NULL,
  project_code VARCHAR(100) NULL,
  modules TEXT NULL,
  settings TEXT NULL,
  access_roles TEXT NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_business_reg_code (code),
  CONSTRAINT fk_business_reg_enterprise FOREIGN KEY (enterprise_id) REFERENCES enterprises (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ERP and MES configuration values (JSON), by domain and section. Read by business scripts through eagle.config.
CREATE TABLE domain_settings (
  domain VARCHAR(16) NOT NULL,
  section VARCHAR(64) NOT NULL,
  setting_key VARCHAR(64) NOT NULL,
  value TEXT NULL,
  updated_by VARCHAR(64) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (domain, section, setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE device_groups (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id INT UNSIGNED NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_device_groups_code (code),
  CONSTRAINT fk_device_groups_parent FOREIGN KEY (parent_id) REFERENCES device_groups (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE cps_devices ADD COLUMN group_id INT UNSIGNED NULL, ADD KEY ix_devices_group (group_id),
  ADD CONSTRAINT fk_devices_group FOREIGN KEY (group_id) REFERENCES device_groups (id) ON DELETE SET NULL;

ALTER TABLE roles ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1;
