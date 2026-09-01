import { pool } from "./pool.js";
import { ProductDelivery } from "../src/types.js";

// All SQL for product_deliveries. One row per product - see the migration for
// why there is no attempt history.

interface DeliveryRow {
  product_id: number;
  site_id: number | string | null;
  /** Joined from wp_sites, so a renamed store reads correctly here too. */
  site_name: string | null;
  external_id: string;
  remote_job_id: number | string | null;
  remote_product_id: number | string | null;
  status: string;
  edit_url: string | null;
  error_code: string | null;
  error_message: string | null;
  media_imported: number;
  media_failed: unknown;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

const toIso = (value: string) => new Date(value.replace(" ", "T")).toISOString();
const toIsoOrNull = (value: string | null) => (value ? toIso(value) : null);

/** BIGINT arrives as a string once it passes the safe integer range. */
const toNumberOrNull = (value: number | string | null) =>
  value == null ? null : Number(value);

/**
 * MariaDB stores JSON as LONGTEXT, so this comes back as a string. A malformed
 * value reads as "no failures" rather than taking down the product load - the
 * list is advisory, and losing it must not cost the delivery status beside it.
 */
const parseMediaFailed = (value: unknown): string[] => {
  if (value == null) return [];
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

const mapDelivery = (row: DeliveryRow): ProductDelivery => ({
  externalId: row.external_id,
  siteId: toNumberOrNull(row.site_id),
  siteName: row.site_name,
  status: row.status,
  remoteJobId: toNumberOrNull(row.remote_job_id),
  remoteProductId: toNumberOrNull(row.remote_product_id),
  editUrl: row.edit_url,
  errorCode: row.error_code,
  errorMessage: row.error_message,
  mediaImported: Number(row.media_imported) || 0,
  mediaFailed: parseMediaFailed(row.media_failed),
  deliveredAt: toIsoOrNull(row.delivered_at),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const SELECT_COLS = `d.product_id, d.site_id, s.name AS site_name, d.external_id,
                     d.remote_job_id, d.remote_product_id, d.status,
                     d.edit_url, d.error_code, d.error_message, d.media_imported,
                     d.media_failed, d.delivered_at, d.created_at, d.updated_at`;

// LEFT JOIN, not INNER: a delivery outlives the store it went to (the column is
// ON DELETE SET NULL), and losing the whole row would be worse than losing the
// name of a store that no longer exists.
const FROM_DELIVERY = `FROM product_deliveries d LEFT JOIN wp_sites s ON s.id = d.site_id`;

export async function getDelivery(productId: number): Promise<ProductDelivery | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} ${FROM_DELIVERY} WHERE d.product_id = ?`,
    [productId]
  );
  return rows.length > 0 ? mapDelivery(rows[0] as DeliveryRow) : null;
}

/**
 * Opens (or reopens) a delivery, clearing whatever the last attempt left behind.
 *
 * A retry has to start from a clean row: keeping the previous error alongside a
 * fresh 'sending' status would show the user a failure that is no longer
 * happening. The remote ids are cleared for the same reason - the create call
 * has not been made yet, and the store may hand back different ones.
 */
export async function beginDelivery(
  productId: number,
  externalId: string,
  siteId: number | null
): Promise<void> {
  await pool.query(
    `INSERT INTO product_deliveries (product_id, site_id, external_id, status)
          VALUES (?, ?, ?, 'sending')
     ON DUPLICATE KEY UPDATE
          site_id = VALUES(site_id),
          external_id = VALUES(external_id),
          status = 'sending',
          remote_job_id = NULL,
          remote_product_id = NULL,
          edit_url = NULL,
          error_code = NULL,
          error_message = NULL,
          media_imported = 0,
          media_failed = NULL,
          delivered_at = NULL`,
    [productId, siteId, externalId]
  );
}

/** What the store told us when it accepted the create call. */
export async function recordDeliveryAccepted(
  productId: number,
  opts: { remoteJobId: number; remoteProductId: number | null; status: string }
): Promise<void> {
  await pool.query(
    `UPDATE product_deliveries
        SET remote_job_id = ?, remote_product_id = ?, status = ?
      WHERE product_id = ?`,
    [opts.remoteJobId, opts.remoteProductId, opts.status, productId]
  );
}

export interface DeliveryProgress {
  status: string;
  remoteProductId?: number | null;
  editUrl?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  mediaImported?: number;
  mediaFailed?: string[];
}

/**
 * Folds one poll result into the row.
 *
 * COALESCE on the fields the store only fills in at the end: an intermediate
 * poll omits edit_url and the media counts, and taking those absences literally
 * would blank out what a previous poll had already established.
 */
export async function recordDeliveryProgress(
  productId: number,
  progress: DeliveryProgress
): Promise<void> {
  await pool.query(
    `UPDATE product_deliveries
        SET status = ?,
            remote_product_id = COALESCE(?, remote_product_id),
            edit_url = COALESCE(?, edit_url),
            error_code = ?,
            error_message = ?,
            media_imported = COALESCE(?, media_imported),
            media_failed = COALESCE(?, media_failed),
            delivered_at = IF(? = 'done', CURRENT_TIMESTAMP(3), delivered_at)
      WHERE product_id = ?`,
    [
      progress.status,
      progress.remoteProductId ?? null,
      progress.editUrl || null,
      progress.errorCode || null,
      progress.errorMessage || null,
      progress.mediaImported ?? null,
      progress.mediaFailed ? JSON.stringify(progress.mediaFailed) : null,
      progress.status,
      productId,
    ]
  );
}

/**
 * Marks a delivery failed for a reason of our own - the store was unreachable,
 * the payload could not be built, the user stopped it. Distinct from a 'failed'
 * status the store itself reported, which arrives through recordDeliveryProgress
 * carrying the store's own error code.
 */
export async function failDelivery(
  productId: number,
  message: string,
  code = "local_error"
): Promise<void> {
  await pool.query(
    `UPDATE product_deliveries
        SET status = 'failed', error_code = ?, error_message = ?
      WHERE product_id = ?`,
    [code, message, productId]
  );
}
