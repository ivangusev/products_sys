-- The one image WooCommerce publishes as the product's featured image.
--
-- Separate from in_final_set rather than derived from it: the final set is
-- everything that gets delivered, and exactly one of those is the picture the
-- store shows first. A flag on the image row - rather than a featured_image_id
-- on products - means the pick disappears with the image it names, so deleting
-- a picture can never leave a product pointing at a row that is gone.
--
-- "At most one per product" is enforced by setFeaturedImage clearing the
-- product's other rows in the same transaction. MariaDB has no partial unique
-- index to state it as a constraint instead.
--
-- Nothing is backfilled. 0 on every row means "no explicit pick", and the
-- workspace derives one: the enhanced version of whichever supplier photo
-- research judged the clearest, falling back to the first final-set image.
ALTER TABLE product_images
  ADD COLUMN is_featured TINYINT(1) NOT NULL DEFAULT 0 AFTER in_final_set;
