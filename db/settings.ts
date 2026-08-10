import { pool } from "./pool.js";

// Key/value settings store.
//
// The API key is write-only from the browser's point of view: getPublicSettings()
// reports only whether one is set plus a short hint, and the full value never
// leaves the server. Use getOpenAiKey() for server-side AI calls.

const KEY_OPENAI_API_KEY = "openai_api_key";
const KEY_OPENAI_MODEL = "openai_model";

export const DEFAULT_OPENAI_MODEL = "gpt-5";

/** What the browser is allowed to see. */
export interface PublicSettings {
  openAiModel: string;
  openAiKeySet: boolean;
  /** Last 4 characters of the stored key, e.g. "a3f9". Empty when unset. */
  openAiKeyHint: string;
}

export interface SettingsUpdate {
  /** undefined = leave unchanged, null or "" = clear, string = replace. */
  openAiKey?: string | null;
  openAiModel?: string;
}

async function readSetting(key: string): Promise<string | null> {
  const [rows] = await pool.query<any[]>(
    "SELECT setting_value FROM settings WHERE setting_key = ?",
    [key]
  );
  return rows.length > 0 ? rows[0].setting_value : null;
}

async function writeSetting(key: string, value: string | null): Promise<void> {
  await pool.query(
    `INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
    [key, value]
  );
}

export async function getPublicSettings(): Promise<PublicSettings> {
  const [model, apiKey] = await Promise.all([
    readSetting(KEY_OPENAI_MODEL),
    readSetting(KEY_OPENAI_API_KEY),
  ]);

  return {
    openAiModel: model || DEFAULT_OPENAI_MODEL,
    openAiKeySet: Boolean(apiKey),
    openAiKeyHint: apiKey ? apiKey.slice(-4) : "",
  };
}

export async function updateSettings(update: SettingsUpdate): Promise<PublicSettings> {
  if (update.openAiModel !== undefined) {
    await writeSetting(KEY_OPENAI_MODEL, update.openAiModel.trim() || DEFAULT_OPENAI_MODEL);
  }

  // Absent means "leave it alone" - that is what lets the client save the model
  // without ever having to send the key back.
  if (update.openAiKey !== undefined) {
    const trimmed = update.openAiKey === null ? "" : update.openAiKey.trim();
    await writeSetting(KEY_OPENAI_API_KEY, trimmed === "" ? null : trimmed);
  }

  return getPublicSettings();
}

/** Server-side only. Never return this over the API. */
export async function getOpenAiKey(): Promise<string | null> {
  return readSetting(KEY_OPENAI_API_KEY);
}

/** Server-side only. */
export async function getOpenAiModel(): Promise<string> {
  return (await readSetting(KEY_OPENAI_MODEL)) || DEFAULT_OPENAI_MODEL;
}
