import { pool } from "./pool.js";
import { getLatestJobsByProduct, getLatestJobForProduct } from "./jobs.js";
import { Product, ProductImage, ImageSource } from "../src/types.js";

// All SQL for products + product_images lives here. Routes never write SQL.

interface ProductRow {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
}

interface ImageRow {
  id: number;
  product_id: number;
  filename: string;
  source: ImageSource;
  in_final_set: number;
  created_at: string;
  updated_at: string;
}

// MariaDB hands back "YYYY-MM-DD HH:MM:SS.mmm" in server-local time (dateStrings
// is on). The API has always spoken ISO-8601, so normalise here.
const toIso = (value: string) => new Date(value.replace(" ", "T")).toISOString();

const mapImage = (row: ImageRow): ProductImage => ({
  id: row.id,
  productId: row.product_id,
  filename: row.filename,
  url: `/uploads/${row.product_id}/${encodeURIComponent(row.filename)}`,
  source: row.source,
  inFinalSet: Boolean(row.in_final_set),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const mapProduct = (row: ProductRow, images: ProductImage[]): Product => ({
  id: row.id,
  title: row.title,
  images,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

export async function listProducts(): Promise<Product[]> {
  const [productRows] = await pool.query<any[]>(
    "SELECT id, title, created_at, updated_at FROM products ORDER BY created_at DESC, id DESC"
  );
  if (productRows.length === 0) return [];

  // One extra query for every image, stitched in JS - not N+1 per product.
  const [imageRows] = await pool.query<any[]>(
    `SELECT id, product_id, filename, source, in_final_set, created_at, updated_at
       FROM product_images
      ORDER BY created_at ASC, id ASC`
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
    "SELECT id, title, created_at, updated_at FROM products WHERE id = ?",
    [id]
  );
  if (productRows.length === 0) return null;

  const [imageRows] = await pool.query<any[]>(
    `SELECT id, product_id, filename, source, in_final_set, created_at, updated_at
       FROM product_images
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

export async function productExists(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>("SELECT 1 FROM products WHERE id = ?", [id]);
  return rows.length > 0;
}

/** Creates a bare product row. There is nothing to set yet - a product is just an id. */
export async function createProduct(): Promise<number> {
  const [result] = await pool.query<any>("INSERT INTO products () VALUES ()");
  return result.insertId as number;
}

export async function addImage(
  productId: number,
  filename: string,
  source: ImageSource = "raw_supplier"
): Promise<number> {
  const [result] = await pool.query<any>(
    "INSERT INTO product_images (product_id, filename, source) VALUES (?, ?, ?)",
    [productId, filename, source]
  );
  await touchProduct(productId);
  return result.insertId as number;
}

export async function getImage(
  productId: number,
  imageId: number
): Promise<ImageRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT id, product_id, filename, source, in_final_set, created_at, updated_at
       FROM product_images
      WHERE id = ? AND product_id = ?`,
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

/** products.updated_at only auto-updates when a products column changes, so bump it explicitly. */
async function touchProduct(productId: number): Promise<void> {
  await pool.query("UPDATE products SET updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [
    productId,
  ]);
}
