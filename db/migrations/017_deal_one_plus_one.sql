-- Whether this product is sold as a "1+1" deal.
--
-- A property of the product rather than of a single run: it changes the name the
-- store lists it under, and it changes what the NAS banner has to say - two units
-- and the offer on the front of it, not one product on its own. Kept as a column
-- so the toggle survives a reload and so every entry point into the pipeline -
-- the Run button, the banner step of the tracker, a delivery - reads the same
-- answer instead of each being told separately.
--
-- The "1+1" that appears at the end of title_he is written by the toggle, not
-- derived here: the name is what ships to WooCommerce and what the image prompts
-- quote, and having one stored name means every one of them agrees.
ALTER TABLE products
  ADD COLUMN deal_1_plus_1 TINYINT(1) NOT NULL DEFAULT 0 AFTER title_he;
