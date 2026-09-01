-- Multiple WooCommerce stores.
--
-- Until now there was exactly one store, held as three rows in `settings`
-- (wp_site_url / wp_app_username / wp_app_password). A product could only ever
-- go to that one place, so nothing needed to record where it went. Now the user
-- picks a store per delivery, which means the store has to be a row with an id
-- that a delivery and a job can point at.
--
-- app_password is the WordPress Application Password, stored in plaintext the
-- same way the OpenAI key is in `settings`, and never sent to the browser -
-- see db/wpSites.ts.
--
-- is_default marks the store the deliver button preselects for a product that
-- has never been delivered. At most one row has it; db/wpSites.ts enforces that,
-- rather than a constraint, because "exactly one" is not expressible here.
--
-- is_enabled keeps a store configured but out of the deliver dropdown.
CREATE TABLE wp_sites (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name         VARCHAR(128) NOT NULL,
  site_url     VARCHAR(255) NOT NULL,
  username     VARCHAR(128) NOT NULL DEFAULT '',
  app_password VARCHAR(255) NULL,
  is_default   TINYINT(1) NOT NULL DEFAULT 0,
  is_enabled   TINYINT(1) NOT NULL DEFAULT 1,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                   ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_wp_sites_default (is_default)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Which store this product's one delivery row went to. Still one row per
-- product: delivering the same product to a second store replaces what is known
-- about the first, and this column is what stops the surviving row claiming to
-- describe a store it never went to.
--
-- ON DELETE SET NULL rather than CASCADE: removing a store must not erase the
-- history of products that were sent to it. The row then reads as "delivered to
-- a store that no longer exists", which is the truth.
ALTER TABLE product_deliveries
  ADD COLUMN site_id BIGINT UNSIGNED NULL AFTER product_id,
  ADD CONSTRAINT fk_product_deliveries_site
    FOREIGN KEY (site_id) REFERENCES wp_sites(id) ON DELETE SET NULL;

-- Which store a queued delivery is for. Null on every other job type - the
-- runner only reads it when the job is a delivery. It lives on the job because
-- the choice is made when the button is clicked and has to survive until the
-- runner picks the job up, possibly minutes later behind other work.
ALTER TABLE jobs
  ADD COLUMN site_id BIGINT UNSIGNED NULL AFTER type,
  ADD CONSTRAINT fk_jobs_site
    FOREIGN KEY (site_id) REFERENCES wp_sites(id) ON DELETE SET NULL;

-- Carry the single configured store over as the first, default one. Named after
-- its hostname, which is recognisable and renameable. Skipped when no store was
-- ever configured, leaving an empty list to fill in from the settings modal.
INSERT INTO wp_sites (name, site_url, username, app_password, is_default, is_enabled)
SELECT
  SUBSTRING_INDEX(SUBSTRING_INDEX(SUBSTRING_INDEX(u.setting_value, '://', -1), '/', 1), '@', -1),
  u.setting_value,
  COALESCE((SELECT s.setting_value FROM settings s WHERE s.setting_key = 'wp_app_username'), ''),
  (SELECT s.setting_value FROM settings s WHERE s.setting_key = 'wp_app_password'),
  1,
  1
FROM settings u
WHERE u.setting_key = 'wp_site_url'
  AND u.setting_value IS NOT NULL
  AND u.setting_value <> '';

-- Every delivery that already exists went to that one store, by definition.
UPDATE product_deliveries
   SET site_id = (SELECT id FROM wp_sites ORDER BY id ASC LIMIT 1)
 WHERE site_id IS NULL;

-- Two sources of truth for the same credential is how they drift apart.
DELETE FROM settings
 WHERE setting_key IN ('wp_site_url', 'wp_app_username', 'wp_app_password');
