-- Package signatures (packages/signing.js): who signed a registered package and whether that publisher is trusted;
-- the publishers whose packages this installation trusts.

ALTER TABLE business_packages
  ADD COLUMN signature TEXT NULL,
  ADD COLUMN signer_key VARCHAR(16) NULL,
  ADD COLUMN signer_name VARCHAR(100) NULL,
  ADD COLUMN signer_trusted TINYINT(1) NOT NULL DEFAULT 0;

CREATE TABLE trusted_publishers (
  key_id VARCHAR(16) NOT NULL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  public_key TEXT NOT NULL,
  added_by VARCHAR(64) NULL,
  added_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
