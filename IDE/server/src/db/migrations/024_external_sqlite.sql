-- SQLite files as external sources: kind 'sqlite' keeps the full path of the file in database_name.
ALTER TABLE external_sources MODIFY database_name VARCHAR(1024) NOT NULL;
