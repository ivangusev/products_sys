-- Delivery of a product to the WooCommerce store.
--
-- One row per product, not one per attempt: the ingest API keys on external_id
-- ("pms-<product id>"), so re-posting the same product returns the original
-- remote job rather than creating a second listing. There is exactly one remote
-- product per local product, and this row is what we know about it.
--
-- remote_job_id / remote_product_id are the store's ids, unrelated to anything
-- in this database - hence the prefix. Both are null until the create call is
-- accepted.
--
-- `status` mirrors the ingest API's own vocabulary (queued, importing_media,
-- generating, applying, acf, done, failed) plus 'sending', which is ours: it
-- covers the window after we start the POST and before the store has told us a
-- status of its own. A VARCHAR rather than an ENUM because the remote side owns
-- these values and can add one without asking us.
--
-- media_failed holds the store's list of images it could not download. A job
-- can finish 'done' with entries in it, so it is kept separately from the error
-- columns, which mean the delivery itself failed.
CREATE TABLE product_deliveries (
  product_id        BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  external_id       VARCHAR(64)  NOT NULL,
  remote_job_id     BIGINT       NULL,
  remote_product_id BIGINT       NULL,
  status            VARCHAR(32)  NOT NULL DEFAULT 'sending',
  edit_url          TEXT         NULL,
  error_code        VARCHAR(64)  NULL,
  error_message     TEXT         NULL,
  media_imported    INT          NOT NULL DEFAULT 0,
  media_failed      LONGTEXT     NULL,
  delivered_at      DATETIME(3)  NULL,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                        ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_product_deliveries_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
