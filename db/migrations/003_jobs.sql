-- Background jobs.
--
-- Job state lives here rather than in memory so that the executor (currently an
-- in-process async function) can be moved to a separate process or a real queue
-- later without changing the HTTP API or the frontend.
--
-- cancel_requested is a column for the same reason: stopping a job must keep
-- working once the runner no longer shares memory with the API server.

CREATE TABLE jobs (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_id       BIGINT UNSIGNED NOT NULL,
  type             VARCHAR(64) NOT NULL DEFAULT 'identify_product',
  status           ENUM('queued','running','succeeded','failed','cancelled')
                       NOT NULL DEFAULT 'queued',
  cancel_requested TINYINT(1) NOT NULL DEFAULT 0,
  result           TEXT NULL,
  error            TEXT NULL,
  started_at       DATETIME(3) NULL,
  finished_at      DATETIME(3) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                       ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_jobs_product
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  KEY idx_jobs_product (product_id, created_at),
  KEY idx_jobs_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
