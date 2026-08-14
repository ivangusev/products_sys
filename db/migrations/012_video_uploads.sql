-- Supplier videos.
--
-- A product can now be created from - or have added to it - a video as well as
-- photographs. A video is a supplier asset like a raw photo, but it is not an
-- image: nothing in the enrichment pipeline can read it, and no <img> can draw
-- it. Both facts are carried by giving it its own source value rather than a
-- boolean flag:
--
--   * every pipeline stage already selects `source = 'raw_supplier'`, so
--     'raw_video' is excluded from research, enhancement and generation without
--     any stage having to learn what a video is;
--   * the UI's source badges and filter pills key off the same column.
--
-- poster_filename is the extracted key frame, a real .jpg sitting beside the
-- video in uploads/<productId>/. It is what the card, the catalog thumbnail and
-- the <video poster> attribute all draw, so a video row has something to show
-- everywhere an image row would. NULL when ffmpeg was not available to extract
-- one - the UI falls back to a placeholder rather than a broken image.
ALTER TABLE product_images
  MODIFY COLUMN source ENUM(
    'raw_supplier','raw_video','normalized','gpt_enhanced','web_sourced',
    'gpt_created','nanobanana','nasbridge'
  ) NOT NULL DEFAULT 'raw_supplier',
  ADD COLUMN poster_filename VARCHAR(255) NULL AFTER filename;
