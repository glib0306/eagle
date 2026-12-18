-- Application lifecycle (packages/lifecycle.js): owner, industry and archiving of projects.

ALTER TABLE business_projects
  ADD COLUMN owner VARCHAR(64) NULL,
  ADD COLUMN industry VARCHAR(64) NULL,
  ADD COLUMN archived_at DATETIME(3) NULL;

UPDATE business_projects SET owner = created_by WHERE owner IS NULL;
