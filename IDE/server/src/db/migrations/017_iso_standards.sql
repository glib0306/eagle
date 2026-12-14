-- ISO standards support.
-- ISO/IEC 27001 A.8.15: tamper-evident audit trail (HMAC-SHA256 chain, written by src/iso/audit-chain.js).
ALTER TABLE audit_log
  ADD COLUMN prev_hash CHAR(64) NULL,
  ADD COLUMN row_hash CHAR(64) NULL;

-- ISO/IEC 27001 A.5.17: previous password hashes, so recent passwords are not chosen again.
CREATE TABLE password_history (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  changed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_password_history_user (user_id, id),
  CONSTRAINT fk_password_history_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ISO 9001 8.3.4 / 8.3.6: review and approval of design changes (a reviewer other than the author).
CREATE TABLE iso_design_reviews (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  source VARCHAR(16) NOT NULL,
  version_id INT UNSIGNED NOT NULL,
  decision VARCHAR(16) NOT NULL,
  reviewer VARCHAR(64) NOT NULL,
  comment TEXT NULL,
  decided_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_iso_design_review (source, version_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ISO 9001 10.2: nonconformity and corrective action (CAPA).
CREATE TABLE iso_nonconformities (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(20) NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NULL,
  source VARCHAR(32) NOT NULL DEFAULT 'process',
  severity VARCHAR(16) NOT NULL DEFAULT 'minor',
  status VARCHAR(16) NOT NULL DEFAULT 'open',
  owner VARCHAR(64) NULL,
  due_date DATE NULL,
  containment TEXT NULL,
  root_cause TEXT NULL,
  corrective_action TEXT NULL,
  verification TEXT NULL,
  reported_by VARCHAR(64) NOT NULL,
  action_by VARCHAR(64) NULL,
  verified_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  closed_at DATETIME(3) NULL,
  UNIQUE KEY uq_iso_ncr_code (code),
  KEY ix_iso_ncr_status (status, due_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
