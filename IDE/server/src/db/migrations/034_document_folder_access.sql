-- Folder permissions of documents (resources/documents.js): the roles that may use a folder; subfolders inherit them.

ALTER TABLE doc_folders ADD COLUMN roles TEXT NULL;
