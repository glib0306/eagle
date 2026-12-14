-- Table behaviour declared in data models (formulas, checks, state machines, ledgers, event rules). Rows are kept.
-- datamodel_rules: the behaviour of each app_<name> table as last applied, and the user who applied it (rule actions
--   that start activities run as that user, like an event trigger's owner).
-- datamodel_transitions: every state change made through a transition (who, when, from, to).
-- datamodel_rule_runs: what the rules did after a change was saved (events, activities, messages) and what failed.

CREATE TABLE datamodel_rules (
  table_name VARCHAR(64) NOT NULL PRIMARY KEY,
  model_code VARCHAR(100) NULL,
  rules MEDIUMTEXT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  owner_user_id INT NULL,
  applied_at DATETIME(3) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE datamodel_transitions (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  table_name VARCHAR(64) NOT NULL,
  row_key VARCHAR(255) NOT NULL,
  transition VARCHAR(64) NOT NULL,
  from_state VARCHAR(64) NULL,
  to_state VARCHAR(64) NOT NULL,
  username VARCHAR(64) NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL,
  KEY ix_transitions_row (table_name, row_key(180))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE datamodel_rule_runs (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  table_name VARCHAR(64) NOT NULL,
  rule_name VARCHAR(64) NOT NULL,
  action VARCHAR(16) NOT NULL,
  row_key VARCHAR(255) NULL,
  status VARCHAR(10) NOT NULL,
  detail VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL,
  KEY ix_rule_runs_table (table_name, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
