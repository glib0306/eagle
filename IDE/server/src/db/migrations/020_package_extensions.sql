-- Package extensions (Odoo-style inheritance): a package changes a resource another package owns, without copying it.
-- business_resources.base_content holds the resource's own content while extensions apply to it (NULL otherwise);
-- business_resources.content is then the result every reader sees.

ALTER TABLE business_resources ADD COLUMN base_content MEDIUMTEXT NULL AFTER content;

CREATE TABLE business_resource_extensions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL,
  code VARCHAR(100) NOT NULL,
  package_id INT UNSIGNED NOT NULL,
  package_name VARCHAR(100) NOT NULL,
  description VARCHAR(255) NULL,
  ops MEDIUMTEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_resource_ext (kind, code, package_name),
  KEY ix_resource_ext_package (package_id),
  CONSTRAINT fk_resource_ext_package FOREIGN KEY (package_id) REFERENCES business_packages (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
