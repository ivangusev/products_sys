-- Whether a store gets the ACF custom fields alongside the gallery.
--
-- The payload's `acf` object carries the NAS banner and the video shortcode.
-- Both depend on the store having those Advanced Custom Fields defined; a store
-- that does not is better off receiving the product without them than receiving
-- fields it will not write.
--
-- Defaults to 1, which is what every existing store has been doing.
ALTER TABLE wp_sites
  ADD COLUMN send_acf TINYINT(1) NOT NULL DEFAULT 1 AFTER app_password;
