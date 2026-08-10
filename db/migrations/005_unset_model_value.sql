-- The model picker's single option now carries an empty value, and an unset
-- model resolves to DEFAULT_OPENAI_MODEL in db/settings.ts at use time.
--
-- Clear any concrete model literal previously written into the row (004 handled
-- 'gpt-5'; 'gpt-5.6' could have been stored since) so the row is genuinely unset
-- and future changes to the default actually take effect.

UPDATE settings
   SET setting_value = NULL
 WHERE setting_key = 'openai_model'
   AND (setting_value IN ('gpt-5', 'gpt-5.6') OR setting_value = '');
