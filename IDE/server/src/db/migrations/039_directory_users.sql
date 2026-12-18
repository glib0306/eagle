-- Accounts from a local directory (LDAP / Active Directory): they sign in with the directory password.
ALTER TABLE users
  ADD COLUMN auth_source VARCHAR(16) NOT NULL DEFAULT 'local' AFTER password_hash,
  ADD COLUMN directory_dn VARCHAR(512) NULL AFTER auth_source;
