-- IEC 62264-1 (ISA-95) equipment hierarchy: the level of a device group (site, area, work_center, work_unit).
ALTER TABLE device_groups ADD COLUMN isa95_level VARCHAR(20) NULL;

-- ISO 3166-1 alpha-2 country of an enterprise.
ALTER TABLE enterprises ADD COLUMN country CHAR(2) NULL;
