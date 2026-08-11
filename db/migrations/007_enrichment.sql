-- Product enrichment pipeline.
--
-- The identification job grew from "name this photo" into a six-stage pipeline:
-- research the product on the web, harvest candidate images, verify each one is
-- genuinely the same model, normalise everything to a square WooCommerce-friendly
-- file, redraw the supplier shots with gpt-image-2, and generate new marketing
-- images with Hebrew copy.
--
-- Three things needed storage: the Hebrew name (asked for explicitly, "for later
-- use"), enough provenance on every image to know where it came from and what it
-- was derived from, and a stage marker on jobs so the UI can show progress
-- through a run that now takes minutes rather than seconds.

ALTER TABLE products
  ADD COLUMN title_he      VARCHAR(255) NOT NULL DEFAULT '' AFTER title,
  -- Brand, model code, confidence, search query and source URLs from the research
  -- stage. One JSON column rather than six, because nothing reads these
  -- individually yet - they exist so a later feature does not have to re-pay for
  -- the research call.
  ADD COLUMN research_json JSON NULL AFTER title_he;

-- 'normalized'  - sharp-processed copy of a supplier image (pixels unchanged)
-- 'gpt_enhanced'- gpt-image-2 redraw of a supplier image (repainted)
-- 'web_sourced' - harvested online and verified as the same product
-- 'gpt_created' - newly generated marketing image
-- nanobanana/nasbridge are kept so existing rows and the deferred UI still read.
ALTER TABLE product_images
  MODIFY COLUMN source ENUM(
    'raw_supplier','normalized','gpt_enhanced','web_sourced','gpt_created',
    'nanobanana','nasbridge'
  ) NOT NULL DEFAULT 'raw_supplier',
  -- main | lifestyle | product_use | feature | size | color | installation
  ADD COLUMN kind            VARCHAR(32)   NULL AFTER source,
  -- The supplier image this was derived from. Lets the UI show the faithful and
  -- the redrawn version side by side instead of as unexplained near-duplicates.
  ADD COLUMN derived_from_id BIGINT UNSIGNED NULL AFTER kind,
  ADD COLUMN origin_url      VARCHAR(1024) NULL AFTER derived_from_id,
  ADD COLUMN alt_he          VARCHAR(255)  NULL AFTER origin_url,
  ADD COLUMN width           SMALLINT UNSIGNED NULL AFTER alt_he,
  ADD COLUMN height          SMALLINT UNSIGNED NULL AFTER width,
  ADD COLUMN prompt_used     TEXT          NULL AFTER height,
  -- SET NULL rather than CASCADE: deleting the supplier original should orphan the
  -- derived images, not silently delete work that was paid for.
  ADD CONSTRAINT fk_product_images_derived
    FOREIGN KEY (derived_from_id) REFERENCES product_images(id) ON DELETE SET NULL;

ALTER TABLE jobs
  ADD COLUMN stage       VARCHAR(32) NULL AFTER status,
  -- Position within the current stage, e.g. "verifying 2 of 5". Both zero when the
  -- stage has no meaningful item count.
  ADD COLUMN stage_index TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER stage,
  ADD COLUMN stage_total TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER stage_index;
