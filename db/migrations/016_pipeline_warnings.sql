-- Images a pipeline stage tried to make and lost.
--
-- A per-image failure does not fail the run: the rest of the batch already went
-- through, so the stage records what did not make it as a note and finishes
-- 'succeeded'. That left the tracker with no way to tell a stage that produced
-- everything from one that produced half of it - both had images to show for
-- themselves, so both read as done.
--
-- One JSON object per product, keyed by the tracker's own step names
-- ('enhance', 'generate', 'banner') and holding how many images that step lost
-- the last time it ran. A key is removed as soon as a later run of that step
-- loses nothing, so the object is empty for a product whose pipeline is clean.
--
-- Deliberately not derived from the job rows: a step's last run is not the
-- product's last job, and running any other step would otherwise clear a
-- warning that is still true.
ALTER TABLE products
  ADD COLUMN pipeline_warnings JSON NULL AFTER research_json;
