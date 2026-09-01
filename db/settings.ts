import { pool } from "./pool.js";

// Key/value settings store.
//
// Secrets are write-only from the browser's point of view: getPublicSettings()
// reports only whether one is set plus a short hint, and the full value never
// leaves the server. Use getOpenAiKey() server-side.
//
// The WooCommerce stores used to live here as three keys. They are rows in
// wp_sites now - see db/wpSites.ts - because there can be more than one.

const KEY_OPENAI_API_KEY = "openai_api_key";
const KEY_OPENAI_MODEL = "openai_model";
const KEY_IMAGE_DELIVERY_MODE = "image_delivery_mode";
const KEY_IMAGE_MODEL = "openai_image_model";

// Must be a vision-capable model - identification sends an image.
export const DEFAULT_OPENAI_MODEL = "gpt-5.6";

// The image generation/editing model. gpt-image-2 specifically, because it is the
// first of the family that renders Hebrew reliably - gpt-image-1 garbles non-Latin
// scripts, which would defeat the whole point of the generated marketing images.
// Not exposed in the settings UI; it is an implementation detail of the pipeline,
// overridable through the settings table if a newer model appears.
export const DEFAULT_IMAGE_MODEL = "gpt-image-2";

/** "" (default) sends a public URL; "base64" inlines the bytes. */
export type ImageDeliveryMode = "" | "base64";

/** What the browser is allowed to see. */
export interface PublicSettings {
  /**
   * The raw stored value, which is normally "" - the model picker's only option
   * has an empty value. Bind form controls to this.
   */
  openAiModel: string;
  /** What an empty openAiModel actually resolves to. Display only. */
  openAiModelEffective: string;
  /** "" = image URL (default), "base64" = inline upload. */
  imageDeliveryMode: ImageDeliveryMode;
  openAiKeySet: boolean;
  /** Last 4 characters of the stored key, e.g. "a3f9". Empty when unset. */
  openAiKeyHint: string;
}

export interface SettingsUpdate {
  /** undefined = leave unchanged, null or "" = clear, string = replace. */
  openAiKey?: string | null;
  openAiModel?: string;
  imageDeliveryMode?: string;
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
  const [model, apiKey, delivery] = await Promise.all([
    readSetting(KEY_OPENAI_MODEL),
    readSetting(KEY_OPENAI_API_KEY),
    readSetting(KEY_IMAGE_DELIVERY_MODE),
  ]);

  return {
    imageDeliveryMode: delivery === "base64" ? "base64" : "",
    // Raw, not resolved: the picker binds to "" and DEFAULT_OPENAI_MODEL is
    // applied at use time by getOpenAiModel().
    openAiModel: model ?? "",
    openAiModelEffective: model || DEFAULT_OPENAI_MODEL,
    openAiKeySet: Boolean(apiKey),
    openAiKeyHint: apiKey ? apiKey.slice(-4) : "",
  };
}

export async function updateSettings(update: SettingsUpdate): Promise<PublicSettings> {
  if (update.openAiModel !== undefined) {
    // Empty stays empty. Coercing it to the default here would freeze today's
    // default into the row, so a future change to DEFAULT_OPENAI_MODEL would
    // silently not apply.
    const model = update.openAiModel.trim();
    await writeSetting(KEY_OPENAI_MODEL, model === "" ? null : model);
  }

  if (update.imageDeliveryMode !== undefined) {
    // Anything other than the explicit opt-in stores as unset = URL mode.
    const mode = update.imageDeliveryMode.trim();
    await writeSetting(KEY_IMAGE_DELIVERY_MODE, mode === "base64" ? "base64" : null);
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

export async function getImageDeliveryMode(): Promise<ImageDeliveryMode> {
  return (await readSetting(KEY_IMAGE_DELIVERY_MODE)) === "base64" ? "base64" : "";
}

/** Server-side only. */
export async function getImageModel(): Promise<string> {
  return (await readSetting(KEY_IMAGE_MODEL)) || DEFAULT_IMAGE_MODEL;
}
