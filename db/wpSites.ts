import { pool } from "./pool.js";
import { WpSite } from "../src/types.js";

// All SQL for wp_sites - the WooCommerce stores products can be delivered to.
//
// Application passwords follow the same write-only contract as the OpenAI key:
// mapSite() reports only whether one is stored plus its last 4 characters, and
// the value itself leaves this module through getSiteAuth() alone, server-side.

interface SiteRow {
  id: number;
  name: string;
  site_url: string;
  username: string;
  app_password: string | null;
  send_acf: number;
  is_default: number;
  is_enabled: number;
  created_at: string;
  updated_at: string;
}

const toIso = (value: string) => new Date(value.replace(" ", "T")).toISOString();

const mapSite = (row: SiteRow): WpSite => ({
  id: Number(row.id),
  name: row.name,
  siteUrl: row.site_url,
  username: row.username,
  appPasswordSet: Boolean(row.app_password),
  // The last block of the password WordPress generates, which is what the user
  // sees when they look the credential up in their profile.
  appPasswordHint: row.app_password ? row.app_password.slice(-4) : "",
  sendAcf: Boolean(row.send_acf),
  isDefault: Boolean(row.is_default),
  isEnabled: Boolean(row.is_enabled),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const SELECT_COLS = `id, name, site_url, username, app_password, send_acf,
                     is_default, is_enabled, created_at, updated_at`;

/** Ordered so the default store leads and the rest are alphabetical. */
export async function listSites(): Promise<WpSite[]> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} FROM wp_sites ORDER BY is_default DESC, name ASC, id ASC`
  );
  return (rows as SiteRow[]).map(mapSite);
}

export async function getSite(id: number): Promise<WpSite | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} FROM wp_sites WHERE id = ?`,
    [id]
  );
  return rows.length > 0 ? mapSite(rows[0] as SiteRow) : null;
}

export interface SiteInput {
  name?: string;
  siteUrl?: string;
  username?: string;
  /** undefined = leave the stored secret alone, null or "" = clear it. */
  appPassword?: string | null;
  /** Whether the payload's `acf` object goes to this store. */
  sendAcf?: boolean;
  isDefault?: boolean;
  isEnabled?: boolean;
}

/** Trailing slash stripped so every caller can append "/wp-json/..." blindly. */
const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "");

/**
 * WordPress shows a generated application password as 24 characters in six
 * space-separated groups of four, purely so it is readable, and people paste it
 * exactly as shown. The spaces are not part of the credential.
 */
const normalizePassword = (value: string) => value.trim().replace(/\s+/g, "");

/** Falls back to the hostname, so a store is never nameless in the dropdown. */
function resolveName(name: string | undefined, siteUrl: string): string {
  const trimmed = (name ?? "").trim();
  if (trimmed) return trimmed.slice(0, 128);
  try {
    return new URL(siteUrl).hostname;
  } catch {
    return siteUrl.slice(0, 128);
  }
}

/** Clears is_default everywhere except `keepId`. */
async function clearOtherDefaults(keepId: number): Promise<void> {
  await pool.query("UPDATE wp_sites SET is_default = 0 WHERE id <> ?", [keepId]);
}

/**
 * Makes sure a default still exists after a change that may have removed it.
 *
 * Without one the deliver button has nothing to preselect for a product that
 * has never been delivered, so the first enabled store takes the role. Only an
 * empty list leaves no default at all.
 */
async function ensureDefaultExists(): Promise<void> {
  const [rows] = await pool.query<any[]>(
    "SELECT id FROM wp_sites WHERE is_default = 1 LIMIT 1"
  );
  if (rows.length > 0) return;

  const [candidates] = await pool.query<any[]>(
    "SELECT id FROM wp_sites ORDER BY is_enabled DESC, id ASC LIMIT 1"
  );
  if (candidates.length === 0) return;
  await pool.query("UPDATE wp_sites SET is_default = 1 WHERE id = ?", [candidates[0].id]);
}

export async function createSite(input: SiteInput): Promise<WpSite> {
  const siteUrl = normalizeUrl(input.siteUrl ?? "");
  const password = input.appPassword ? normalizePassword(input.appPassword) : "";

  // The first store is the default whether or not the user asked for it -
  // otherwise the only store there is would not be preselected anywhere.
  const [existing] = await pool.query<any[]>("SELECT COUNT(*) AS c FROM wp_sites");
  const isFirst = Number(existing[0].c) === 0;
  const isDefault = input.isDefault === true || isFirst;

  const [result] = await pool.query<any>(
    `INSERT INTO wp_sites
       (name, site_url, username, app_password, send_acf, is_default, is_enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      resolveName(input.name, siteUrl),
      siteUrl,
      (input.username ?? "").trim(),
      password === "" ? null : password,
      input.sendAcf === false ? 0 : 1,
      isDefault ? 1 : 0,
      input.isEnabled === false ? 0 : 1,
    ]
  );

  const id = result.insertId as number;
  if (isDefault) await clearOtherDefaults(id);

  const site = await getSite(id);
  if (!site) throw new Error("Store disappeared immediately after insert");
  return site;
}

/**
 * Partial update: an absent field is left as it is. That is what lets the modal
 * save a renamed store without having to send the password back - which it
 * could not do anyway, never having received it.
 */
export async function updateSite(id: number, input: SiteInput): Promise<WpSite | null> {
  const current = await getSite(id);
  if (!current) return null;

  const sets: string[] = [];
  const params: any[] = [];

  const siteUrl = input.siteUrl !== undefined ? normalizeUrl(input.siteUrl) : current.siteUrl;

  if (input.siteUrl !== undefined) {
    sets.push("site_url = ?");
    params.push(siteUrl);
  }
  // Re-resolved against the (possibly new) URL, so clearing the name falls back
  // to the current hostname rather than to the old one.
  if (input.name !== undefined || input.siteUrl !== undefined) {
    sets.push("name = ?");
    params.push(resolveName(input.name ?? current.name, siteUrl));
  }
  if (input.username !== undefined) {
    sets.push("username = ?");
    params.push(input.username.trim());
  }
  if (input.appPassword !== undefined) {
    const password = input.appPassword === null ? "" : normalizePassword(input.appPassword);
    sets.push("app_password = ?");
    params.push(password === "" ? null : password);
  }
  if (input.sendAcf !== undefined) {
    sets.push("send_acf = ?");
    params.push(input.sendAcf ? 1 : 0);
  }
  if (input.isEnabled !== undefined) {
    sets.push("is_enabled = ?");
    params.push(input.isEnabled ? 1 : 0);
  }
  // Only ever set here. The default is moved by making another store the
  // default, never by leaving the system without one.
  if (input.isDefault === true) {
    sets.push("is_default = 1");
  }

  if (sets.length > 0) {
    await pool.query(`UPDATE wp_sites SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
  }

  if (input.isDefault === true) await clearOtherDefaults(id);

  // A store that has just been disabled may have been the default, and a
  // disabled default would preselect a store the dropdown does not even list.
  if (input.isEnabled === false) {
    await pool.query("UPDATE wp_sites SET is_default = 0 WHERE id = ?", [id]);
    await ensureDefaultExists();
  }

  return getSite(id);
}

export async function deleteSite(id: number): Promise<boolean> {
  const [result] = await pool.query<any>("DELETE FROM wp_sites WHERE id = ?", [id]);
  if (result.affectedRows === 0) return false;
  await ensureDefaultExists();
  return true;
}

/** The store a product with no delivery history is offered first. */
export async function getDefaultSiteId(): Promise<number | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT id FROM wp_sites
      WHERE is_enabled = 1
      ORDER BY is_default DESC, id ASC LIMIT 1`
  );
  return rows.length > 0 ? Number(rows[0].id) : null;
}

/**
 * Everything needed to call one store's REST API, or null unless all three
 * parts are stored - a URL with no credentials, or credentials with nowhere to
 * send them, cannot publish anything. Callers get one "configured or not"
 * answer rather than three fields to check.
 *
 * Server-side only. Never return this over the API.
 */
export async function getSiteAuth(id: number): Promise<{
  siteUrl: string;
  username: string;
  appPassword: string;
  name: string;
  /** Whether this store gets the payload's ACF custom fields. */
  sendAcf: boolean;
} | null> {
  const [rows] = await pool.query<any[]>(
    "SELECT name, site_url, username, app_password, send_acf FROM wp_sites WHERE id = ?",
    [id]
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  if (!row.site_url || !row.username || !row.app_password) return null;
  return {
    siteUrl: row.site_url,
    username: row.username,
    appPassword: row.app_password,
    name: row.name,
    sendAcf: Boolean(row.send_acf),
  };
}
