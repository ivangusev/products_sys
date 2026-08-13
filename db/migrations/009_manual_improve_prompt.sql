-- The manual "Improve Image" button lets a user re-edit any single image with
-- their own free-text instruction, independent of the automatic enrichment
-- pipeline. The pipeline already writes its own internal prompt to
-- prompt_used for every gpt_enhanced/gpt_created image it produces, so
-- reusing that column here would make the prompt note on an image card show
-- up for every AI-touched image rather than only the ones a person
-- deliberately improved. Gets its own column instead.
ALTER TABLE product_images
  ADD COLUMN user_prompt TEXT NULL AFTER prompt_used;
