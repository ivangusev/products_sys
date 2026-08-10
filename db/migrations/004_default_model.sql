-- 002 seeded openai_model as 'gpt-5', which is not in OpenAI's vision-capable
-- model list (gpt-5.6 / 5.5 / 5.4 / 5.4-mini / 5.4-nano / gpt-5-mini / gpt-5-nano),
-- so an identification job using it would fail.
--
-- Null it out so the value falls through to DEFAULT_OPENAI_MODEL in db/settings.ts.

UPDATE settings
   SET setting_value = NULL
 WHERE setting_key = 'openai_model'
   AND setting_value = 'gpt-5';
