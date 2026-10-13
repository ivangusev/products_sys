import { pool } from "./pool.js";
import { getLatestJobsByProduct, getLatestJobForProduct } from "./jobs.js";
import { getDelivery } from "./deliveries.js";
import {
  Job,
  Product,
  ProductSummary,
  ProductImage,
  ProductDelivery,
  ProductResearch,
  ListingEdits,
  PipelineWarnings,
  WARNABLE_STEPS,
  WarnableStep,
  ImageSource,
  ImageKind,
  ImageTag,
  normalizeKind,
} from "../src/types.js";
import { dealName } from "../src/lib/deal.js";

// All SQL for products + product_images lives here. Routes never write SQL.

// Every column the two selects need, in one place - the list is now long enough
// that keeping the product and list queries in sync by hand invites drift.
const IMAGE_COLUMNS = `id, product_id, filename, poster_filename, source, kind, tags,
                       derived_from_id, origin_url, alt_he, width, height, prompt_used,
                       user_prompt, duration_ms, tokens_used, in_final_set, is_featured,
                       created_at, updated_at`;

interface ProductRow {
  id: number;
  title: string;
  title_he: string;
  deal_1_plus_1: number;
  research_json: unknown;
  pipeline_warnings: unknown;
  tokens_used: number | string;
  created_at: string;
  updated_at: string;
}

interface ImageRow {
  id: number;
  product_id: number;
  filename: string;
  /** The extracted key frame, on video rows. Null on images. */
  poster_filename: string | null;
  source: ImageSource;
  /** Raw VARCHAR: may still hold a pre-rename name, so normalizeKind decides. */
  kind: string | null;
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
  is_featured: number;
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

/** The two public URLs for a stored file. Derived, never stored. */
/**
 * The `?v=` on both URLs is the image row's own id, and it is what makes deleting
 * an image and generating a new one show the new picture.
 *
 * Filenames are handed out by reserveFilename, which only avoids names that exist
 * on disk right now - so deleting "<product> banner.jpg" frees that name, and the
 * next generated banner is written under it again. The bytes are new, the path is
 * identical, and both the browser and the thumbnail route (which serves
 * `immutable` for a year, on the promise that a path never changes meaning) go on
 * showing the deleted image. The gallery looked stale because it genuinely was.
 *
 * Row ids are auto-increment and never reused, so a new row is a new URL even when
 * it lands on an old filename - which fixes the staleness without weakening the
 * caching, and without putting a hash or a counter into filenames that WooCommerce
 * shows to shoppers.
 */
const imageUrl = (productId: number, filename: string, version: number) =>
  `/uploads/${productId}/${encodeURIComponent(filename)}?v=${version}`;
const imageThumbUrl = (productId: number, filename: string, version: number) =>
  `/thumbs/${productId}/${encodeURIComponent(filename)}?v=${version}`;

/** Videos are the one source that is not an image file. Asked in one place. */
const isVideoSource = (source: ImageSource) => source === "raw_video";

/**
 * Where the small square crop of a row comes from.
 *
 * For a video that is its extracted poster frame, never the video itself - the
 * thumbnail route hands the file to sharp, which cannot decode an mp4. Empty
 * when a video has no poster, so callers fall back to a placeholder rather than
 * to `url`, which would put a video file in an <img>.
 */
const rowThumbUrl = (row: ImageRow): string => {
  if (!isVideoSource(row.source)) {
    return imageThumbUrl(row.product_id, row.filename, row.id);
  }
  return row.poster_filename
    ? imageThumbUrl(row.product_id, row.poster_filename, row.id)
    : "";
};

const mapImage = (row: ImageRow): ProductImage => ({
  id: row.id,
  productId: row.product_id,
  filename: row.filename,
  url: imageUrl(row.product_id, row.filename, row.id),
  thumbUrl: rowThumbUrl(row),
  isVideo: isVideoSource(row.source),
  posterUrl: row.poster_filename
    ? imageUrl(row.product_id, row.poster_filename, row.id)
    : null,
  source: row.source,
  kind: normalizeKind(row.kind),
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
  isFeatured: Boolean(row.is_featured),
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

/**
 * Same string-or-object dance as parseResearch, but the empty object is the
 * answer for anything unreadable: a product with no warnings and a product whose
 * warnings column is malformed both mean "nothing known to have failed", and the
 * tracker would rather show a step plainly than show a warning it cannot count.
 */
const parseWarnings = (value: unknown): PipelineWarnings => {
  const parsed = (() => {
    if (value == null) return null;
    if (typeof value === "object") return value;
    if (typeof value !== "string") return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  })();

  if (!parsed || typeof parsed !== "object") return {};

  const warnings: PipelineWarnings = {};
  for (const step of WARNABLE_STEPS) {
    const count = Number((parsed as Record<string, unknown>)[step]);
    if (Number.isFinite(count) && count > 0) warnings[step] = count;
  }
  return warnings;
};

const mapProduct = (
  row: ProductRow,
  images: ProductImage[],
  delivery: ProductDelivery | null
): Product => ({
  id: row.id,
  title: row.title,
  titleHe: row.title_he,
  dealOnePlusOne: Boolean(row.deal_1_plus_1),
  research: parseResearch(row.research_json),
  pipelineWarnings: parseWarnings(row.pipeline_warnings),
  // BIGINT comes back as a string from mysql2 once it exceeds the safe integer
  // range, and as a number below it. Normalise so the API always sends a number.
  tokensUsed: Number(row.tokens_used) || 0,
  images,
  delivery,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

// The cover image is the final-set pick if there is one, else the oldest
// upload. Written once here because both the list and the single-summary query
// have to agree with each other - and with summarizeProduct() in the browser,
// which derives the same row from a product it already holds.
const COVER_JOIN = `
  LEFT JOIN product_images cover ON cover.id = (
    SELECT id FROM product_images pi
     WHERE pi.product_id = p.id
     ORDER BY pi.in_final_set DESC, pi.created_at ASC, pi.id ASC
     LIMIT 1
  )`;

/**
 * Only the columns a catalog row draws.
 *
 * Notably not the whole image row: prompt_used and user_prompt are TEXT holding
 * entire generation prompts, and at a thousand products that was megabytes of
 * JSON to render a thousand 48px thumbnails. The filename is enough - both URLs
 * are derived from it.
 *
 * The source and poster come along because a product whose only asset is a
 * video gets a video cover, and the sidebar draws that from the poster frame.
 */
const COVER_COLUMNS = `cover.id AS cov_id, cover.filename AS cov_filename,
                       cover.source AS cov_source, cover.poster_filename AS cov_poster`;

interface Counts {
  total: number;
  final: number;
}

const mapSummary = (row: any, counts: Counts, job: Job | null): ProductSummary => ({
  id: row.id,
  title: row.title,
  titleHe: row.title_he,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
  job,
  coverImage:
    row.cov_id == null
      ? null
      : {
          id: row.cov_id,
          url: imageUrl(row.id, row.cov_filename, row.cov_id),
          thumbUrl: rowThumbUrl({
            id: row.cov_id,
            product_id: row.id,
            filename: row.cov_filename,
            poster_filename: row.cov_poster,
            source: row.cov_source,
          } as ImageRow),
          isVideo: isVideoSource(row.cov_source),
        },
  imageCount: counts.total,
  finalSetCount: counts.final,
});

/**
 * Per-product image and final-set counts, for the sidebar's "3/8" badge. One
 * aggregate query - a GROUP BY, not a row per image sent back to the client.
 *
 * Scoped to `ids` when a page was asked for, and left unscoped otherwise: for
 * the whole catalog one sequential pass over idx_product_images_cover beats a
 * thousand index dives, and for a page of twenty the reverse is true.
 */
async function imageCountsByProduct(ids?: number[]): Promise<Map<number, Counts>> {
  const counts = new Map<number, Counts>();
  if (ids && ids.length === 0) return counts;

  const [rows] = await pool.query<any[]>(
    `SELECT product_id, COUNT(*) AS total, COALESCE(SUM(in_final_set), 0) AS final_count
       FROM product_images
      ${ids ? "WHERE product_id IN (?)" : ""}
      GROUP BY product_id`,
    ids ? [ids] : []
  );
  for (const row of rows as any[]) {
    counts.set(row.product_id, {
      total: Number(row.total),
      final: Number(row.final_count),
    });
  }
  return counts;
}

export interface ListProductsOptions {
  /** Omit for the whole catalog, which is what the sidebar asks for today. */
  limit?: number | null;
  offset?: number | null;
}

export interface ProductPage {
  products: ProductSummary[];
  /** How many products exist in total, not how many came back in `products`. */
  total: number;
}

/**
 * The catalog list: every product, with a cover image and counts but not its
 * images. A product's full image list is fetched separately, on demand, by
 * getProduct() when it's actually opened - see GET /api/products/:id.
 *
 * Paging is optional and currently unused: a thousand slim rows is around 20KB
 * over the wire, so the sidebar loads the lot and searches it locally, which is
 * instant in a way a round trip per keystroke is not. The parameter exists so
 * that a catalog which outgrows that can start paging without a server change.
 */
export async function listProducts(opts: ListProductsOptions = {}): Promise<ProductPage> {
  const limit = opts.limit ?? null;
  const offset = opts.offset ?? 0;

  const [rows] = await pool.query<any[]>(
    `SELECT p.id, p.title, p.title_he, p.created_at, p.updated_at, ${COVER_COLUMNS}
       FROM products p ${COVER_JOIN}
      -- By id, not by created_at: the id is the supplier's product number, and
      -- the sidebar is read as a numbered list of them. Import order is not the
      -- same thing - a batch uploaded today can carry any numbers at all.
      ORDER BY p.id DESC
      ${limit === null ? "" : "LIMIT ? OFFSET ?"}`,
    limit === null ? [] : [limit, offset]
  );

  if (rows.length === 0) {
    return { products: [], total: limit === null ? 0 : await countProducts() };
  }

  const ids = rows.map((row) => row.id as number);
  const [countsByProduct, jobsByProduct] = await Promise.all([
    imageCountsByProduct(limit === null ? undefined : ids),
    getLatestJobsByProduct(limit === null ? undefined : ids),
  ]);

  return {
    products: rows.map((row) =>
      mapSummary(
        row,
        countsByProduct.get(row.id) ?? { total: 0, final: 0 },
        jobsByProduct.get(row.id) || null
      )
    ),
    // Only worth a second query when the caller cannot count the rows itself.
    total: limit === null ? rows.length : await countProducts(),
  };
}

async function countProducts(): Promise<number> {
  const [rows] = await pool.query<any[]>("SELECT COUNT(*) AS c FROM products");
  return Number(rows[0].c);
}

/**
 * One catalog row. This is what a job event carries to every connected browser,
 * so it exists to keep getProduct() - and every image row with it - off that
 * path entirely.
 */
export async function getProductSummary(id: number): Promise<ProductSummary | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT p.id, p.title, p.title_he, p.created_at, p.updated_at,
            (SELECT COUNT(*) FROM product_images pi WHERE pi.product_id = p.id) AS total,
            (SELECT COALESCE(SUM(pi.in_final_set), 0) FROM product_images pi
              WHERE pi.product_id = p.id) AS final_count,
            ${COVER_COLUMNS}
       FROM products p ${COVER_JOIN}
      WHERE p.id = ?`,
    [id]
  );
  if (rows.length === 0) return null;

  const row = rows[0];
  return mapSummary(
    row,
    { total: Number(row.total), final: Number(row.final_count) },
    await getLatestJobForProduct(id)
  );
}

export async function getProduct(id: number): Promise<Product | null> {
  const [productRows] = await pool.query<any[]>(
    `SELECT id, title, title_he, deal_1_plus_1, research_json, pipeline_warnings,
            tokens_used, created_at, updated_at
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
    ...mapProduct(
      productRows[0] as ProductRow,
      (imageRows as ImageRow[]).map(mapImage),
      await getDelivery(id)
    ),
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
  // A 1+1 product is listed under its name plus the offer, and research knows
  // nothing about the offer - it names the object in the photographs. Applying
  // the tail here rather than in the stage is what stops a re-run silently
  // dropping it: every write of the Hebrew name goes through this function, so
  // the stored name carries the offer exactly when the flag says it should.
  const name = dealName(titleHe, await isDealProduct(id));

  await pool.query(
    `UPDATE products
        SET title = ?, title_he = ?, research_json = ?, updated_at = CURRENT_TIMESTAMP(3)
      WHERE id = ?`,
    [titleEn.slice(0, 255), name.slice(0, 255), JSON.stringify(research), id]
  );
}

/**
 * Saves hand edits to the listing copy into the research payload, where research
 * wrote it. Returns false when there is no such product, or no research to edit.
 */
export async function setProductListing(id: number, edits: ListingEdits): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    "SELECT research_json FROM products WHERE id = ?",
    [id]
  );
  const research = rows.length > 0 ? parseResearch(rows[0].research_json) : null;
  if (!research) return false;

  const updated: ProductResearch = { ...research };
  if (edits.shortDescriptionHe !== undefined) {
    updated.shortDescriptionHe = edits.shortDescriptionHe.trim();
  }
  if (edits.tagsHe !== undefined) updated.tagsHe = cleanList(edits.tagsHe);
  if (edits.sizeOptions !== undefined) updated.sizeOptions = cleanList(edits.sizeOptions);

  await pool.query(
    `UPDATE products SET research_json = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`,
    [JSON.stringify(updated), id]
  );
  return true;
}

const cleanList = (items: string[]): string[] => [
  ...new Set(items.map((item) => String(item).trim()).filter(Boolean)),
];

const isDealProduct = async (id: number): Promise<boolean> => {
  const [rows] = await pool.query<any[]>(
    "SELECT deal_1_plus_1 FROM products WHERE id = ?",
    [id]
  );
  return Boolean(rows[0]?.deal_1_plus_1);
};

/**
 * Marks a product as sold two-for-one, or stops it being.
 *
 * The name is rewritten with the flag rather than derived from it at every point
 * of use: the Hebrew name is what WooCommerce lists, what the image prompts
 * quote and what the workspace shows, and one stored name is the only way all
 * three say the same thing. dealName is its own inverse, so toggling back off
 * gives the product its plain name again and toggling on twice adds one offer.
 *
 * Returns false when there is no such product, so the route can answer 404
 * rather than reporting a success that changed nothing.
 */
export async function setProductDeal(id: number, isDeal: boolean): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    "SELECT title_he FROM products WHERE id = ?",
    [id]
  );
  if (rows.length === 0) return false;

  const [result] = await pool.query<any>(
    `UPDATE products
        SET deal_1_plus_1 = ?, title_he = ?, updated_at = CURRENT_TIMESTAMP(3)
      WHERE id = ?`,
    [isDeal ? 1 : 0, dealName(rows[0].title_he ?? "", isDeal).slice(0, 255), id]
  );
  return result.affectedRows > 0;
}


/**
 * Written at the end of a step that draws images, with the number of images it
 * set out to make and did not get.
 *
 * Zero removes the key rather than storing it, so "no warning" is one state and
 * not two. Only the step that just ran is touched: what the other steps lost the
 * last time they ran is still true, and re-running one of them says nothing
 * about the others.
 *
 * A step that had nothing to do must not call this at all - it attempted no
 * image, so it neither earned a warning nor cleared the one already there.
 */
export async function setStepWarning(
  id: number,
  step: WarnableStep,
  failed: number
): Promise<void> {
  const path = `$.${step}`;
  await pool.query(
    failed > 0
      ? `UPDATE products
            SET pipeline_warnings =
                  JSON_SET(COALESCE(pipeline_warnings, JSON_OBJECT()), ?, ?),
                updated_at = CURRENT_TIMESTAMP(3)
          WHERE id = ?`
      : `UPDATE products
            SET pipeline_warnings = JSON_REMOVE(COALESCE(pipeline_warnings, JSON_OBJECT()), ?),
                updated_at = CURRENT_TIMESTAMP(3)
          WHERE id = ?`,
    failed > 0 ? [path, failed, id] : [path, id]
  );
}

export async function productExists(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>("SELECT 1 FROM products WHERE id = ?", [id]);
  return rows.length > 0;
}

/**
 * Creates a bare product row. There is nothing to set yet - a product is just an id.
 *
 * `id` is supplied when the import read one out of the supplier's filenames
 * ("95 (3).png" -> product 95); omitted, AUTO_INCREMENT picks. An id that is
 * already taken raises ER_DUP_ENTRY off the primary key, and that - not a
 * preceding SELECT - is what makes "this product already exists" race-proof
 * when two imports of the same supplier folder land at once.
 *
 * MariaDB moves the AUTO_INCREMENT counter past any explicit id above it, so
 * hand-placed and generated ids cannot collide later either.
 */
export async function createProduct(id?: number | null): Promise<number> {
  if (id == null) {
    const [result] = await pool.query<any>("INSERT INTO products () VALUES ()");
    return result.insertId as number;
  }
  // insertId is unreliable for an explicit key, so return what we asked for.
  await pool.query("INSERT INTO products (id) VALUES (?)", [id]);
  return id;
}

/** Everything the pipeline can record about an image it produced. */
export interface AddImageOptions {
  source?: ImageSource;
  /** The extracted key frame, on a 'raw_video' row. Never set on an image. */
  posterFilename?: string | null;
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
       (product_id, filename, poster_filename, source, kind, tags, derived_from_id,
        origin_url, alt_he, width, height, prompt_used, duration_ms, tokens_used)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      productId,
      filename,
      opts.posterFilename ?? null,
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

/**
 * Sets the Hebrew alt on a supplier photo and on every enhanced version made
 * from it, so a re-run of research reaches images enhanced before it.
 */
export async function setSupplierImageAlt(
  productId: number,
  imageId: number,
  altHe: string
): Promise<void> {
  await pool.query(
    `UPDATE product_images SET alt_he = ?
      WHERE product_id = ? AND (id = ? OR (derived_from_id = ? AND source = 'gpt_enhanced'))`,
    [altHe.slice(0, 255), productId, imageId, imageId]
  );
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
  const flag = inFinalSet ? 1 : 0;
  const [result] = await pool.query<any>(
    // Unstarring clears the featured flag in the same statement: the featured
    // image is one of the final set by definition, so a row that just left it
    // cannot still be the one the store shows first.
    `UPDATE product_images
        SET in_final_set = ?, is_featured = IF(?, is_featured, 0)
      WHERE id = ? AND product_id = ?`,
    [flag, flag, imageId, productId]
  );
  if (result.affectedRows > 0) await touchProduct(productId);
  return result.affectedRows > 0;
}

/**
 * Makes one image the product's featured image, clearing whichever row held the
 * flag before.
 *
 * Both statements run on a single connection inside a transaction, so no read
 * can land between them and see a product with two featured images - or with
 * none, which the workspace would silently paper over by falling back to its
 * derived default and make the user's click look like it did nothing.
 */
export async function setFeaturedImage(
  productId: number,
  imageId: number
): Promise<boolean> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [result] = await conn.query<any>(
      "UPDATE product_images SET is_featured = 1 WHERE id = ? AND product_id = ?",
      [imageId, productId]
    );
    // No such image under this product. Nothing was cleared, so the previous
    // pick survives untouched.
    if (result.affectedRows === 0) {
      await conn.rollback();
      return false;
    }

    await conn.query(
      "UPDATE product_images SET is_featured = 0 WHERE product_id = ? AND id <> ?",
      [productId, imageId]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  await touchProduct(productId);
  return true;
}

export async function deleteImage(productId: number, imageId: number): Promise<boolean> {
  const [result] = await pool.query<any>(
    "DELETE FROM product_images WHERE id = ? AND product_id = ?",
    [imageId, productId]
  );
  if (result.affectedRows > 0) await touchProduct(productId);
  return result.affectedRows > 0;
}

/** What a manual "Improve Image" edit records on the row it creates. */
export interface ImageImprovement {
  filename: string;
  width: number;
  height: number;
  /** Exactly what the user typed, so the card can show their instruction back. */
  userPrompt: string;
  /** The full text sent to the model, house rules included. */
  promptUsed?: string | null;
  /** What the improved image is: 'gpt_enhanced' for an edited upload, or the
   *  original's own source when it was already AI-derived. */
  source: ImageSource;
  durationMs?: number | null;
  tokensUsed?: number | null;
}

/**
 * Records a manual "Improve Image" edit as a NEW image derived from the original,
 * leaving that original untouched. Returns the new image's id, or null if the
 * source image was not found under this product.
 *
 * This used to overwrite the original row and its caller deleted the original
 * file, so the only copy of a photo was whatever the last edit produced: a result
 * the user disliked replaced a picture they could not get back. Keeping it costs
 * one row and one file, and it matches what the enhance stage already does with
 * supplier photos - the input stays, and the derived version is a separate image
 * pointing back at it.
 *
 * The star and the featured flag move to the new row in the same transaction, so
 * a read can never land between the two statements. Those flags decide which file
 * the store receives: left on the original they would quietly deliver the
 * un-improved picture, and set on both they would deliver two copies of it.
 *
 * kind, tags and alt text are copied rather than dropped, because they describe
 * the subject and an edit does not change it - an improved NAS banner is still
 * the NAS banner, which is how the delivery payload finds it.
 */
export async function addImprovedImage(
  productId: number,
  sourceImageId: number,
  update: ImageImprovement
): Promise<number | null> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // INSERT ... SELECT so the columns carried over from the original are read
    // and written inside the transaction, rather than round-tripping through the
    // caller and being written back from a stale read.
    const [inserted] = await conn.query<any>(
      `INSERT INTO product_images
         (product_id, filename, source, kind, tags, derived_from_id, alt_he,
          width, height, prompt_used, user_prompt, duration_ms, tokens_used,
          in_final_set, is_featured)
       SELECT product_id, ?, ?, kind, tags, id, alt_he,
              ?, ?, ?, ?, ?, ?,
              in_final_set, is_featured
         FROM product_images
        WHERE id = ? AND product_id = ?`,
      [
        update.filename,
        update.source,
        update.width,
        update.height,
        update.promptUsed ?? null,
        update.userPrompt,
        update.durationMs ?? null,
        update.tokensUsed ?? null,
        sourceImageId,
        productId,
      ]
    );

    // No such image under this product, so the SELECT matched nothing and there
    // is no row to hand the curation over from.
    if (inserted.affectedRows === 0) {
      await conn.rollback();
      return null;
    }

    // The original is kept, but it is no longer the version being sold: it stays
    // in the gallery as the picture the edit started from.
    await conn.query(
      `UPDATE product_images
          SET in_final_set = 0, is_featured = 0, updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ? AND product_id = ?`,
      [sourceImageId, productId]
    );

    await conn.commit();
    await touchProduct(productId);
    return inserted.insertId as number;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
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
