-- Engine phase 1. Additive only.
-- grants: permissions an activity lends to the work it does (its handler, its script and the activities that script calls),
--   e.g. ["database.manage:erp_*", "tasks.assign"], so ordinary users need only executions.run and the business access role.
-- lock_config: the activity's configuration cannot be overridden by the caller's input (always on for activities with grants).
-- sequences: atomic counters for document numbers.

ALTER TABLE business_activities
  ADD COLUMN grants VARCHAR(1000) NULL AFTER required_permission,
  ADD COLUMN lock_config TINYINT(1) NOT NULL DEFAULT 0 AFTER grants;

CREATE TABLE sequences (
  name VARCHAR(100) NOT NULL PRIMARY KEY,
  value BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
