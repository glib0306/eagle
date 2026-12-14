-- Views users make themselves in an application (self-service dashboards, reports and maps; resources/visuals.js).
-- Each belongs to the user who made it; a shared view is seen (not changed) by every user of the application.

CREATE TABLE rt_user_views (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  app_code VARCHAR(100) NOT NULL,
  username VARCHAR(64) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  name VARCHAR(100) NOT NULL,
  content MEDIUMTEXT NOT NULL,
  is_shared TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  KEY ix_user_views_app (app_code, username),
  KEY ix_user_views_shared (app_code, is_shared)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
