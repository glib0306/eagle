-- Document management (SRS DOC-001): folders, documents with versions and metadata, attachment to business rows.
-- The files themselves are in BizDB (doc_blobs / doc_chunks, once per SHA-256 in 512 KB chunks): BizDB backups hold them.

CREATE TABLE doc_folders (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  parent_id INT UNSIGNED NULL,
  name VARCHAR(100) NOT NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_doc_folders_parent (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE doc_blobs (
  sha256 CHAR(64) NOT NULL PRIMARY KEY,
  size BIGINT UNSIGNED NOT NULL,
  chunks INT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE doc_chunks (
  sha256 CHAR(64) NOT NULL,
  seq INT UNSIGNED NOT NULL,
  data MEDIUMBLOB NOT NULL,
  PRIMARY KEY (sha256, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE documents (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  folder_id INT UNSIGNED NULL,
  name VARCHAR(200) NOT NULL,
  title VARCHAR(200) NOT NULL DEFAULT '',
  mime VARCHAR(127) NOT NULL,
  size BIGINT UNSIGNED NOT NULL,
  sha256 CHAR(64) NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  tags VARCHAR(500) NOT NULL DEFAULT '',
  description TEXT NULL,
  content_text MEDIUMTEXT NULL,
  record_table VARCHAR(64) NULL,
  record_key VARCHAR(191) NULL,
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_by VARCHAR(64) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  KEY ix_documents_folder (folder_id, deleted_at),
  KEY ix_documents_record (record_table, record_key),
  KEY ix_documents_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE document_versions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id INT UNSIGNED NOT NULL,
  version INT UNSIGNED NOT NULL,
  name VARCHAR(200) NOT NULL,
  mime VARCHAR(127) NOT NULL,
  size BIGINT UNSIGNED NOT NULL,
  sha256 CHAR(64) NOT NULL,
  comment VARCHAR(500) NOT NULL DEFAULT '',
  created_by VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_document_versions (document_id, version),
  KEY ix_document_versions_sha (sha256)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
