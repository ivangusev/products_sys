-- Application settings, stored as key/value so new settings can be added
-- without a schema change.
--
-- The column is named setting_key rather than `key` because KEY is reserved in
-- MariaDB and would need backticking at every call site.
--
-- Secrets live here in plaintext, the same as they would in an env file, but
-- the API never sends them back to the browser - see db/settings.ts.

CREATE TABLE settings (
  setting_key   VARCHAR(64) NOT NULL PRIMARY KEY,
  setting_value TEXT NULL,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                    ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO settings (setting_key, setting_value) VALUES
  ('openai_model', 'gpt-5'),
  ('openai_api_key', NULL);
