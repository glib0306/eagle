-- Column types of the data models that MySQL stores as plain text: uuid (CHAR(36), a new row gets a new UUID) and
-- geopoint (VARCHAR(40), "latitude,longitude"). Rewritten for every table of a model when the model is applied.

CREATE TABLE datamodel_columns (
  table_name VARCHAR(64) NOT NULL,
  column_name VARCHAR(64) NOT NULL,
  semantic VARCHAR(20) NOT NULL,
  PRIMARY KEY (table_name, column_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
