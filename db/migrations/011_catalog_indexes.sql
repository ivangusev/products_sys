-- Indexes for the catalog listing.
--
-- GET /api/products runs three queries over the whole catalog, and at a
-- thousand products none of them had an index that fit:
--
--   1. products is ordered by created_at DESC, id DESC, which was a filesort of
--      every row.
--   2. The cover image is picked per product by (in_final_set, created_at, id).
--      The existing idx_product_images_lookup leads with product_id but then
--      goes to `source`, so it could not serve that ordering - every product
--      meant reading and sorting all of its image rows.
--   3. The per-product image counts are a GROUP BY over product_images, which
--      had to touch the table rows themselves to read in_final_set.
--
-- idx_product_images_cover covers 2 and 3 at once: leading with product_id and
-- carrying in_final_set, created_at and id means the cover pick and both counts
-- are answered from the index alone, without reading a single row.
--
-- MariaDB before 10.8 stores every index ascending and ignores a DESC keyword,
-- so the mixed-direction sort in the cover subquery still sorts - but now over a
-- handful of index entries for one product rather than the table.

ALTER TABLE products
  ADD INDEX IF NOT EXISTS idx_products_created (created_at, id);

ALTER TABLE product_images
  ADD INDEX IF NOT EXISTS idx_product_images_cover
    (product_id, in_final_set, created_at, id);

-- getLatestJobsByProduct asks for MAX(id) GROUP BY product_id. idx_jobs_product
-- leads with (product_id, created_at), so the id had to come from each row;
-- with (product_id, id) the maximum per group is the last entry in each range.
ALTER TABLE jobs
  ADD INDEX IF NOT EXISTS idx_jobs_product_id (product_id, id);
