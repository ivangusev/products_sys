import { pool } from "./pool.js";
import { Job, JobStatus } from "../src/types.js";

// All SQL for the jobs table. The runner in server/jobs/runner.ts owns the
// behaviour; this module only reads and writes rows.

interface JobRow {
  id: number;
  product_id: number;
  type: string;
  status: JobStatus;
  cancel_requested: number;
  result: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

const toIso = (value: string) => new Date(value.replace(" ", "T")).toISOString();
const toIsoOrNull = (value: string | null) => (value ? toIso(value) : null);

export const mapJob = (row: JobRow): Job => ({
  id: row.id,
  productId: row.product_id,
  type: row.type,
  status: row.status,
  cancelRequested: Boolean(row.cancel_requested),
  result: row.result,
  error: row.error,
  startedAt: toIsoOrNull(row.started_at),
  finishedAt: toIsoOrNull(row.finished_at),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const SELECT_COLS = `id, product_id, type, status, cancel_requested, result, error,
                     started_at, finished_at, created_at, updated_at`;

export const ACTIVE_STATUSES: JobStatus[] = ["queued", "running"];

export async function getJob(id: number): Promise<Job | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} FROM jobs WHERE id = ?`,
    [id]
  );
  return rows.length > 0 ? mapJob(rows[0] as JobRow) : null;
}

/** The most recent job for each of the given products, keyed by product id. */
export async function getLatestJobsByProduct(): Promise<Map<number, Job>> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} FROM jobs
      WHERE id IN (SELECT MAX(id) FROM jobs GROUP BY product_id)`
  );
  const map = new Map<number, Job>();
  for (const row of rows as JobRow[]) {
    map.set(row.product_id, mapJob(row));
  }
  return map;
}

export async function getLatestJobForProduct(productId: number): Promise<Job | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} FROM jobs
      WHERE product_id = ? ORDER BY id DESC LIMIT 1`,
    [productId]
  );
  return rows.length > 0 ? mapJob(rows[0] as JobRow) : null;
}

export async function getActiveJobForProduct(productId: number): Promise<Job | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} FROM jobs
      WHERE product_id = ? AND status IN ('queued','running')
      ORDER BY id DESC LIMIT 1`,
    [productId]
  );
  return rows.length > 0 ? mapJob(rows[0] as JobRow) : null;
}

export async function listActiveJobs(): Promise<Job[]> {
  const [rows] = await pool.query<any[]>(
    `SELECT ${SELECT_COLS} FROM jobs
      WHERE status IN ('queued','running') ORDER BY id ASC`
  );
  return (rows as JobRow[]).map(mapJob);
}

export async function insertJob(productId: number, type: string): Promise<Job> {
  const [result] = await pool.query<any>(
    "INSERT INTO jobs (product_id, type) VALUES (?, ?)",
    [productId, type]
  );
  const job = await getJob(result.insertId as number);
  if (!job) throw new Error("Job disappeared immediately after insert");
  return job;
}

/**
 * Atomically claims a queued job. Returns null when someone else got there first,
 * which is what stops a job ever being executed twice.
 */
export async function claimJob(id: number): Promise<Job | null> {
  const [result] = await pool.query<any>(
    `UPDATE jobs SET status = 'running', started_at = CURRENT_TIMESTAMP(3)
      WHERE id = ? AND status = 'queued'`,
    [id]
  );
  return result.affectedRows === 1 ? getJob(id) : null;
}

/** Oldest queued job ids first. */
export async function getQueuedJobIds(limit: number): Promise<number[]> {
  const [rows] = await pool.query<any[]>(
    "SELECT id FROM jobs WHERE status = 'queued' ORDER BY id ASC LIMIT ?",
    [limit]
  );
  return rows.map((r) => r.id as number);
}

export async function countRunningJobs(): Promise<number> {
  const [rows] = await pool.query<any[]>(
    "SELECT COUNT(*) AS c FROM jobs WHERE status = 'running'"
  );
  return Number(rows[0].c);
}

export async function finishJob(
  id: number,
  status: Extract<JobStatus, "succeeded" | "failed" | "cancelled">,
  opts: { result?: string | null; error?: string | null } = {}
): Promise<Job | null> {
  await pool.query(
    `UPDATE jobs
        SET status = ?, result = ?, error = ?, finished_at = CURRENT_TIMESTAMP(3)
      WHERE id = ?`,
    [status, opts.result ?? null, opts.error ?? null, id]
  );
  return getJob(id);
}

export async function requestCancel(id: number): Promise<void> {
  await pool.query("UPDATE jobs SET cancel_requested = 1 WHERE id = ?", [id]);
}

export async function isCancelRequested(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    "SELECT cancel_requested FROM jobs WHERE id = ?",
    [id]
  );
  return rows.length > 0 && Boolean(rows[0].cancel_requested);
}

/**
 * Cancels a job only while it is still queued. Returns the job when it was
 * actually cancelled, so the caller can tell a queued job from a running one.
 */
export async function cancelIfQueued(id: number): Promise<Job | null> {
  const [result] = await pool.query<any>(
    `UPDATE jobs SET status = 'cancelled', finished_at = CURRENT_TIMESTAMP(3)
      WHERE id = ? AND status = 'queued'`,
    [id]
  );
  return result.affectedRows === 1 ? getJob(id) : null;
}

/**
 * In-process jobs die with the process, so anything still marked running after a
 * restart is stale. Queued rows are deliberately left alone - the runner picks
 * them up on boot.
 */
export async function reapInterruptedJobs(): Promise<number> {
  const [result] = await pool.query<any>(
    `UPDATE jobs
        SET status = 'failed',
            error = 'Interrupted by server restart',
            finished_at = CURRENT_TIMESTAMP(3)
      WHERE status = 'running'`
  );
  return result.affectedRows as number;
}
