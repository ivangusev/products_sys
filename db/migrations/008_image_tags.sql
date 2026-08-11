-- Categorization tags on images.
--
-- `tags` was in the TypeScript types from the start but had no column, so it
-- always read as "Not set" in the UI. The enrichment pipeline now produces images
-- whose category it actually knows, so the field becomes real:
--
--   gpt_enhanced -> 'main product'  (a clean shot of the product itself)
--   gpt_created  -> 'banner'        (when the image carries Hebrew copy)
--                -> 'lifestyle'     (when it does not)
--
-- JSON array rather than a single VARCHAR because the type has always been
-- ImageTag[], the UI reads tags[0], and the remaining tag values ('color grid',
-- 'size grid', 'studio') are ones an image could plausibly carry alongside another.
ALTER TABLE product_images
  ADD COLUMN tags JSON NULL AFTER kind;
