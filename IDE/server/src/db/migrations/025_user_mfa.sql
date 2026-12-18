-- Two-step sign-in (TOTP, RFC 6238): an authenticator app on the user's phone shows a 6-digit code that changes every
-- 30 seconds; it works without any network. The secret is sealed with the installation's master key. Recovery codes
-- are kept as SHA-256 hashes, each usable once. mfa_last_step refuses a code that was already used.

ALTER TABLE users
  ADD COLUMN mfa_enabled TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN mfa_secret_enc VARCHAR(255) NULL,
  ADD COLUMN mfa_pending_enc VARCHAR(255) NULL,
  ADD COLUMN mfa_last_step BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN mfa_recovery TEXT NULL,
  ADD COLUMN mfa_enabled_at DATETIME(3) NULL;
