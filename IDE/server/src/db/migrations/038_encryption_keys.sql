-- Encryption at rest (SEC-001): data keys sealed with the installation's master key; one is active, retired ones
-- stay to read values written before a rotation.
CREATE TABLE encryption_keys (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  purpose VARCHAR(32) NOT NULL DEFAULT 'data',
  key_sealed VARCHAR(255) NOT NULL,
  fingerprint CHAR(16) NOT NULL,
  status VARCHAR(12) NOT NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  retired_at DATETIME(3) NULL,
  KEY ix_encryption_keys_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
