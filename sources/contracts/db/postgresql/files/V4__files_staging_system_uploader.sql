-- egradx-file-storage: a system caller (the application itself: a retention purge, a scripted import) may stage files.
-- It has no user, so a staged file's uploader may be empty, as a file's already may (egradx_file.uploaded_by).
ALTER TABLE egradx_file_staging ALTER COLUMN uploaded_by DROP NOT NULL;
