-- How supplier images are handed to OpenAI.
--
-- NULL/'' = send a public URL to the file under /uploads (needs APP_URL to be an
--           internet-reachable host - OpenAI fetches it from their network).
-- 'base64' = inline the bytes as a data URL (works on localhost, no public host,
--            but is limited by image size).

INSERT INTO settings (setting_key, setting_value) VALUES ('image_delivery_mode', NULL);
