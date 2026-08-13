import { pool } from "./pool.js";
import { getLatestJobsByProduct, getLatestJobForProduct } from "./jobs.js";
import {
  Product,
  ProductImage,
  ProductResearch,
  ImageSource,
  ImageKind,
  ImageTag,
} from "../src/types.js";

// All SQL for products + product_images lives here. Routes never write SQL.

// Every column the two selects need, in one place - the list is now long enough
// that keeping the product and list queries in sync by hand invites drift.
const IMAGE_COLUMNS = `id, product_id, filename, source, kind, tags, derived_from_id,
                       origin_url, alt_he, width, height, prompt_used, user_prompt,
                       duration_ms, tokens_used, in_final_set, created_at, updated_at`;

interface ProductRow {
  id: number;
  title: string;
  title_he: string;
  research_json: unknown;
  tokens_used: number | string;
  created_at: string;
  updated_at: string;
}

interface ImageRow {
  id: number;
  product_id: number;
  filename: string;
  source: ImageSource;
  kind: ImageKind | null;
  tags: unknown;
  derived_from_id: number | null;
  origin_url: string | null;
  alt_he: string | null;
  width: number | null;
  height: number | null;
  prompt_used: string | null;
  user_prompt: string | null;
  duration_ms: number | null;
  tokens_used: number | null;
  in_final_set: number;
  created_at: string;
  updated_at: string;
}

// MariaDB hands back "YYYY-MM-DD HH:MM:SS.mmm" in server-local time (dateStrings
// is on). The API has always spoken ISO-8601, so normalise here.
const toIso = (value: string) => new Date(value.replace(" ", "T")).toISOString();

/**
 * MariaDB stores JSON as LONGTEXT, so mysql2 returns a string here. Accept either
 * shape, and treat anything malformed as "no tags" rather than failing the read.
 */
const parseTags = (value: unknown): ImageTag[] => {
  if (value == null) return [];
  if (Array.isArray(value)) return value as ImageTag[];
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as ImageTag[]) : [];
  } catch {
    return [];
  }
};

const mapImage = (row: ImageRow): ProductImage => ({
  id: row.id,
  productId: row.product_id,
  filename: row.filename,
  url: `/uploads/${row.product_id}/${encodeURIComponent(row.filename)}`,
  source: row.source,
  kind: row.kind,
  tags: parseTags(row.tags),
  derivedFromId: row.derived_from_id,
  originUrl: row.origin_url,
  altHe: row.alt_he,
  width: row.width,
  height: row.height,
  promptUsed: row.prompt_used,
  userPrompt: row.user_prompt,
  durationMs: row.duration_ms,
  tokensUsed: row.tokens_used,
  inFinalSet: Boolean(row.in_final_set),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

/**
 * MariaDB's JSON is LONGTEXT underneath, so mysql2 hands it back as a string here
 * (unlike MySQL 8, which parses it). Accept either, and never let a malformed row
 * take down a product listing.
 */
const parseResearch = (value: unknown): ProductResearch | null => {
  if (value == null) return null;
  if (typeof value === "object") return value as ProductResearch;
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value) as ProductResearch;
  } catch {
    return null;
  }
};

const mapProduct = (row: ProductRow, images: ProductImage[]): Product => ({
  id: row.id,
  title: row.title,
  titleHe: row.title_he,
  research: parseResearch(row.research_json),
  // BIGINT comes back as a string from mysql2 once it exceeds the safe integer
  // range, and as a number below it. Normalise so the API always sends a number.
  tokensUsed: Number(row.tokens_used) || 0,
  images,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

export async function listProducts(): Promise<Product[]> {
  const [productRows] = await pool.query<any[]>(
    `SELECT id, title, title_he, research_json, tokens_used, created_at, updated_at
       FROM products ORDER BY created_at DESC, id DESC`
  );
  if (productRows.length === 0) return [];

  // One extra query for every image, stitched in JS - not N+1 per product.
  const [imageRows] = await pool.query<any[]>(
    `SELECT ${IMAGE_COLUMNS} FROM product_images ORDER BY created_at ASC, id ASC`
  );

  const imagesByProduct = new Map<number, ProductImage[]>();
  for (const row of imageRows as ImageRow[]) {
    const list = imagesByProduct.get(row.product_id);
    if (list) {
      list.push(mapImage(row));
    } else {
      imagesByProduct.set(row.product_id, [mapImage(row)]);
    }
  }

  // Same trick for the latest job, so the UI has job state on first load.
  const jobsByProduct = await getLatestJobsByProduct();

  return (productRows as ProductRow[]).map((row) => ({
    ...mapProduct(row, imagesByProduct.get(row.id) || []),
    job: jobsByProduct.get(row.id) || null,
  }));
}

export async function getProduct(id: number): Promise<Product | null> {
  const [productRows] = await pool.query<any[]>(
    `SELECT id, title, title_he, research_json, tokens_used, created_at, updated_at
       FROM products WHERE id = ?`,
    [id]
  );
  if (productRows.length === 0) return null;

  const [imageRows] = await pool.query<any[]>(
    `SELECT ${IMAGE_COLUMNS} FROM product_images
      WHERE product_id = ?
      ORDER BY created_at ASC, id ASC`,
    [id]
  );

  return {
    ...mapProduct(productRows[0] as ProductRow, (imageRows as ImageRow[]).map(mapImage)),
    job: await getLatestJobForProduct(id),
  };
}

/** Written by the identification job once the model returns a name. */
export async function setProductTitle(id: number, title: string): Promise<void> {
  await pool.query(
    "UPDATE products SET title = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?",
    [title, id]
  );
}

/**
 * Written by the research stage. Both names and the research payload land in one
 * statement so a product is never briefly named in English but not in Hebrew.
 * Columns are VARCHAR(255); the model is asked for short names but truncate
 * defensively rather than letting a long answer fail the whole run.
 */
export async function setProductNames(
  id: number,
  titleEn: string,
  titleHe: string,
  research: ProductResearch
): Promise<void> {
  await pool.query(
    `UPDATE products
        SET title = ?, title_he = ?, research_json = ?, updated_at = CURRENT_TIMESTAMP(3)
      WHERE id = ?`,
    [titleEn.slice(0, 255), titleHe.slice(0, 255), JSON.stringify(research), id]
  );
}


export async function productExists(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>("SELECT 1 FROM products WHERE id = ?", [id]);
  return rows.length > 0;
}

/** Creates a bare product row. There is nothing to set yet - a product is just an id. */
export async function createProduct(): Promise<number> {
  const [result] = await pool.query<any>("INSERT INTO products () VALUES ()");
  return result.insertId as number;
}

/** Everything the pipeline can record about an image it produced. */
export interface AddImageOptions {
  source?: ImageSource;
  kind?: ImageKind | null;
  tags?: ImageTag[];
  derivedFromId?: number | null;
  originUrl?: string | null;
  altHe?: string | null;
  width?: number | null;
  height?: number | null;
  promptUsed?: string | null;
  /** Wall-clock of the AI call that produced this image, including retries. */
  durationMs?: number | null;
  /** total_tokens the AI call reported. Null when it reported none. */
  tokensUsed?: number | null;
}

export async function addImage(
  productId: number,
  filename: string,
  options: AddImageOptions | ImageSource = "raw_supplier"
): Promise<number> {
  // The upload route calls this with a bare source string; the pipeline passes an
  // options object. Accepting both keeps server.ts untouched.
  const opts: AddImageOptions =
    typeof options === "string" ? { source: options } : options;

  const [result] = await pool.query<any>(
    `INSERT INTO product_images
       (product_id, filename, source, kind, tags, derived_from_id, origin_url,
        alt_he, width, height, prompt_used, duration_ms, tokens_used)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      productId,
      filename,
      opts.source ?? "raw_supplier",
      opts.kind ?? null,
      opts.tags && opts.tags.length > 0 ? JSON.stringify(opts.tags) : null,
      opts.derivedFromId ?? null,
      opts.originUrl?.slice(0, 1024) ?? null,
      opts.altHe?.slice(0, 255) ?? null,
      opts.width ?? null,
      opts.height ?? null,
      opts.promptUsed ?? null,
      opts.durationMs ?? null,
      opts.tokensUsed ?? null,
    ]
  );
  await touchProduct(productId);
  return result.insertId as number;
}

export async function getImage(
  productId: number,
  imageId: number
): Promise<ImageRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${IMAGE_COLUMNS} FROM product_images WHERE id = ? AND product_id = ?`,
    [imageId, productId]
  );
  return rows.length > 0 ? (rows[0] as ImageRow) : null;
}

export async function setImageFinalSet(
  productId: number,
  imageId: number,
  inFinalSet: boolean
): Promise<boolean> {
  const [result] = await pool.query<any>(
    "UPDATE product_images SET in_final_set = ? WHERE id = ? AND product_id = ?",
    [inFinalSet ? 1 : 0, imageId, productId]
  );
  if (result.affectedRows > 0) await touchProduct(productId);
  return result.affectedRows > 0;
}

export async function deleteImage(productId: number, imageId: number): Promise<boolean> {
  const [result] = await pool.query<any>(
    "DELETE FROM product_images WHERE id = ? AND product_id = ?",
    [imageId, productId]
  );
  if (result.affectedRows > 0) await touchProduct(productId);
  return result.affectedRows > 0;
}

/** What a manual "Improve Image" edit changes on the image row. */
export interface ImageImprovementUpdate {
  filename: string;
  width: number;
  height: number;
  /** Always overwrites - re-improving an image replaces the previous
   *  instruction, it never accumulates a history of prompts. */
  userPrompt: string;
  /** Set only when the previous source no longer describes the image (e.g. an
   *  untouched raw upload has now been AI-edited). Undefined/null leaves the
   *  existing source alone. */
  source?: ImageSource | null;
  /** Cost of the improve call. Replaces the previous values, matching
   *  userPrompt: the row now describes the edit that produced what is on disk,
   *  not the one before it. */
  durationMs?: number | null;
  tokensUsed?: number | null;
}

/**
 * Overwrites an existing image row after a manual "Improve Image" edit: new
 * file, new dimensions, and the prompt that produced them replace whatever
 * was there before - the row keeps its id, so it stays in place in the grid
 * and in the final set rather than appearing as a new duplicate.
 */
export async function applyImageImprovement(
  productId: number,
  imageId: number,
  update: ImageImprovementUpdate
): Promise<boolean> {
  const [result] = await pool.query<any>(
    `UPDATE product_images
        SET filename = ?, width = ?, height = ?, user_prompt = ?,
            duration_ms = ?, tokens_used = ?,
            source = COALESCE(?, source), updated_at = CURRENT_TIMESTAMP(3)
      WHERE id = ? AND product_id = ?`,
    [
      update.filename,
      update.width,
      update.height,
      update.userPrompt,
      update.durationMs ?? null,
      update.tokensUsed ?? null,
      update.source ?? null,
      imageId,
      productId,
    ]
  );
  if (result.affectedRows > 0) await touchProduct(productId);
  return result.affectedRows > 0;
}

/**
 * Adds to the product's running token total.
 *
 * Incremented in SQL rather than read-modify-written in JS: image calls now run
 * concurrently, so several of these land at once and a read-then-write would
 * lose counts. Also bumps updated_at, so no separate touchProduct is needed.
 */
export async function addProductTokens(
  productId: number,
  tokens: number | null
): Promise<void> {
  if (!tokens || tokens <= 0) return;
  await pool.query(
    `UPDATE products
        SET tokens_used = tokens_used + ?, updated_at = CURRENT_TIMESTAMP(3)
      WHERE id = ?`,
    [tokens, productId]
  );
}

/**
 * Deletes the product row. product_images and jobs both have
 * ON DELETE CASCADE on product_id, so their rows go with it - the caller only
 * needs to clean up the uploads folder on disk afterwards.
 */
export async function deleteProduct(id: number): Promise<boolean> {
  const [result] = await pool.query<any>("DELETE FROM products WHERE id = ?", [id]);
  return result.affectedRows > 0;
}

/** products.updated_at only auto-updates when a products column changes, so bump it explicitly. */
async function touchProduct(productId: number): Promise<void> {
  await pool.query("UPDATE products SET updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [
    productId,
  ]);
}
