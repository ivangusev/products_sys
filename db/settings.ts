import { pool } from "./pool.js";

// Key/value settings store.
//
// Secrets are write-only from the browser's point of view: getPublicSettings()
// reports only whether one is set plus a short hint, and the full value never
// leaves the server. Use getOpenAiKey() / getWordPressAuth() server-side.

const KEY_OPENAI_API_KEY = "openai_api_key";
const KEY_OPENAI_MODEL = "openai_model";
const KEY_IMAGE_DELIVERY_MODE = "image_delivery_mode";
const KEY_IMAGE_MODEL = "openai_image_model";
// The WordPress store products are published to, the account it is published
// through, and the Application Password issued to that account. Not the
// account's login password: WordPress issues application passwords per
// integration, and they are the only credential its REST API accepts over
// Basic auth.
//
// The site URL is the store's own host. APP_URL is a different address - where
// this app is served - so neither substitutes for the other.
const KEY_WP_SITE_URL = "wp_site_url";
const KEY_WP_USERNAME = "wp_app_username";
const KEY_WP_APP_PASSWORD = "wp_app_password";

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
  /** Store root, no trailing slash, e.g. "https://shop.example.com". */
  wpSiteUrl: string;
  /** The WordPress account publishing runs as. Not a secret, so sent in full. */
  wpUsername: string;
  wpAppPasswordSet: boolean;
  /** Last 4 characters of the stored application password. Empty when unset. */
  wpAppPasswordHint: string;
}

export interface SettingsUpdate {
  /** undefined = leave unchanged, null or "" = clear, string = replace. */
  openAiKey?: string | null;
  openAiModel?: string;
  imageDeliveryMode?: string;
  /** undefined = leave unchanged, "" = clear. */
  wpSiteUrl?: string;
  /** undefined = leave unchanged, "" = clear. */
  wpUsername?: string;
  /** Same three-way contract as openAiKey. */
  wpAppPassword?: string | null;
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
  const [model, apiKey, delivery, wpSiteUrl, wpUsername, wpAppPassword] =
    await Promise.all([
      readSetting(KEY_OPENAI_MODEL),
      readSetting(KEY_OPENAI_API_KEY),
      readSetting(KEY_IMAGE_DELIVERY_MODE),
      readSetting(KEY_WP_SITE_URL),
      readSetting(KEY_WP_USERNAME),
      readSetting(KEY_WP_APP_PASSWORD),
    ]);

  return {
    imageDeliveryMode: delivery === "base64" ? "base64" : "",
    // Raw, not resolved: the picker binds to "" and DEFAULT_OPENAI_MODEL is
    // applied at use time by getOpenAiModel().
    openAiModel: model ?? "",
    openAiModelEffective: model || DEFAULT_OPENAI_MODEL,
    openAiKeySet: Boolean(apiKey),
    openAiKeyHint: apiKey ? apiKey.slice(-4) : "",
    wpSiteUrl: wpSiteUrl ?? "",
    wpUsername: wpUsername ?? "",
    wpAppPasswordSet: Boolean(wpAppPassword),
    // The last block of the password WordPress generates, which is what the user
    // sees when they look the credential up in their profile.
    wpAppPasswordHint: wpAppPassword ? wpAppPassword.slice(-4) : "",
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

  if (update.wpSiteUrl !== undefined) {
    // Stored without a trailing slash so every caller can append "/wp-json/..."
    // without having to think about whether one is already there.
    const url = update.wpSiteUrl.trim().replace(/\/+$/, "");
    await writeSetting(KEY_WP_SITE_URL, url === "" ? null : url);
  }

  if (update.wpUsername !== undefined) {
    const username = update.wpUsername.trim();
    await writeSetting(KEY_WP_USERNAME, username === "" ? null : username);
  }

  // Same "absent means leave it alone" contract as the API key, for the same
  // reason: the stored value never reaches the browser, so a save that only
  // changes the username has nothing to send back here.
  if (update.wpAppPassword !== undefined) {
    const trimmed = update.wpAppPassword === null ? "" : update.wpAppPassword.trim();
    // WordPress shows a generated application password as 24 characters split
    // into six space-separated groups of four, purely so it is readable, and
    // people copy it exactly as shown. The spaces are not part of the
    // credential, so strip them before storing.
    const password = trimmed.replace(/\s+/g, "");
    await writeSetting(KEY_WP_APP_PASSWORD, password === "" ? null : password);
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

/**
 * Everything needed to call the store's REST API, or null unless all three
 * parts are stored - a URL with no credentials, or credentials with nowhere to
 * send them, cannot publish anything. Callers get one "configured or not"
 * answer rather than three fields to check.
 *
 * Server-side only. Never return this over the API.
 */
export async function getWordPressAuth(): Promise<{
  siteUrl: string;
  username: string;
  appPassword: string;
} | null> {
  const [siteUrl, username, appPassword] = await Promise.all([
    readSetting(KEY_WP_SITE_URL),
    readSetting(KEY_WP_USERNAME),
    readSetting(KEY_WP_APP_PASSWORD),
  ]);
  if (!siteUrl || !username || !appPassword) return null;
  return { siteUrl, username, appPassword };
}
