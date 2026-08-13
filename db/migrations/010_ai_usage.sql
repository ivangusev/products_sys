-- Per-image AI cost and latency, plus a running total per product.
--
-- Both numbers come back from the OpenAI call that produced the image, and
-- neither was recorded anywhere before: a slow run could only be diagnosed by
-- watching the job bar, and spend could only be read off OpenAI's dashboard with
-- no way to attribute it to a product.
--
-- duration_ms is wall-clock for the whole call including any rate-limit retries,
-- because that is what the run actually cost in time.
--
-- tokens_used is the total_tokens the API reported. Image models bill in tokens
-- for both the prompt and the rendered image, so this is the single number that
-- tracks spend. NULL means the call predates this column or the API returned no
-- usage block - distinct from 0, which would claim the call was free.
ALTER TABLE product_images
  ADD COLUMN duration_ms  INT UNSIGNED NULL AFTER user_prompt,
  ADD COLUMN tokens_used  INT UNSIGNED NULL AFTER duration_ms;

-- Accumulated across every AI call made for this product, including the research
-- call, which produces no image row of its own and would otherwise go unbilled
-- in the UI. Summing the image rows would undercount it.
--
-- NOT NULL DEFAULT 0 rather than nullable: this is a counter that is added to,
-- and a NULL would make every += a no-op.
ALTER TABLE products
  ADD COLUMN tokens_used BIGINT UNSIGNED NOT NULL DEFAULT 0;
