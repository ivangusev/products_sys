-- Initial schema.
--
-- At this stage the system only genuinely knows: a product id, the filenames of
-- the images uploaded against it, and when those happened. `title` is present but
-- starts empty - an LLM step fills it in later, and '' means "pending".
--
-- Everything else the UI currently references (tags, colors, sizes, dimensions,
-- WooCommerce sync, NasBridge results) is intentionally absent until it is real.

CREATE TABLE products (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title      VARCHAR(255) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                 ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE product_images (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_id   BIGINT UNSIGNED NOT NULL,
  filename     VARCHAR(255) NOT NULL,
  source       ENUM('raw_supplier','gpt_enhanced','nanobanana','nasbridge')
                   NOT NULL DEFAULT 'raw_supplier',
  in_final_set TINYINT(1) NOT NULL DEFAULT 0,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                   ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_product_images_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  UNIQUE KEY uq_product_images_file (product_id, filename),
  KEY idx_product_images_lookup (product_id, source, in_final_set)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
