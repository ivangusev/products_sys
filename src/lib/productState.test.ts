import assert from "assert";
import {
  isNewerJob,
  mergeProduct,
  mergeSummary,
  insertSummary,
  upsertSummary,
  summarizeProduct,
} from "./productState.js";
import { Product, Job, ProductImage } from "../types.js";

const img = (id: number, inFinalSet = false): ProductImage =>
  ({ id, productId: 1, filename: `${id}.jpg`, url: "", thumbUrl: "", isVideo: false,
     posterUrl: null, source: "raw_supplier",
     inFinalSet, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
     kind: null, tags: [], derivedFromId: null, originUrl: null, altHe: null, width: null,
     height: null, promptUsed: null, userPrompt: null, durationMs: null, tokensUsed: null }) as ProductImage;

const product = (updatedAt: string, images: ProductImage[] = [], job: Job | null = null): Product =>
  ({ id: 1, title: "t", titleHe: "", research: null, tokensUsed: 0, images,
     createdAt: "2026-01-01T00:00:00.000Z", updatedAt, job }) as Product;

const job = (id: number, updatedAt: string, status: Job["status"] = "running"): Job =>
  ({ id, productId: 1, type: "enrich_product", status, stage: "enhance", stageIndex: 1,
     stageTotal: 3, cancelRequested: false, result: null, error: null, startedAt: null,
     finishedAt: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt }) as Job;

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
};

console.log("isNewerJob");
check("a re-run (higher id) wins over an older-timestamped job", () =>
  assert.strictEqual(isNewerJob(job(5, "2026-01-01T10:00:00.000Z"), job(6, "2026-01-01T09:00:00.000Z")), true));
check("a stale copy of the same job loses", () =>
  assert.strictEqual(isNewerJob(job(5, "2026-01-01T10:00:00.000Z"), job(5, "2026-01-01T09:00:00.000Z")), false));
check("an equal timestamp is treated as newer (last arrival wins ties)", () =>
  assert.strictEqual(isNewerJob(job(5, "2026-01-01T10:00:00.000Z"), job(5, "2026-01-01T10:00:00.000Z")), true));
check("a previous job with no job at all is newer", () =>
  assert.strictEqual(isNewerJob(null, job(1, "2026-01-01T10:00:00.000Z")), true));
check("no incoming job never overwrites", () =>
  assert.strictEqual(isNewerJob(job(1, "2026-01-01T10:00:00.000Z"), null), false));

console.log("\nmergeProduct - the toggle-reverts race");
check("a stale event body does not undo a newer PATCH response", () => {
  // User toggles inFinalSet; the PATCH response (10:05) is already applied when
  // a job event built at 10:00 arrives carrying the pre-toggle images.
  const applied = product("2026-01-01T10:05:00.000Z", [img(1, true)]);
  const staleEvent = product("2026-01-01T10:00:00.000Z", [img(1, false)]);
  const merged = mergeProduct(applied, staleEvent, job(7, "2026-01-01T10:06:00.000Z"));
  assert.strictEqual(merged.images[0].inFinalSet, true, "toggle was reverted");
  assert.strictEqual(merged.job!.id, 7, "newer job should still be applied");
});
check("a newer event body is taken", () => {
  const current = product("2026-01-01T10:00:00.000Z", [img(1)]);
  const fresh = product("2026-01-01T10:05:00.000Z", [img(1), img(2)]);
  assert.strictEqual(mergeProduct(current, fresh, job(7, "2026-01-01T10:05:00.000Z")).images.length, 2);
});
check("identity is preserved when nothing moved", () => {
  const j = job(7, "2026-01-01T10:00:00.000Z");
  const current = product("2026-01-01T10:00:00.000Z", [img(1)], j);
  const older = product("2026-01-01T09:00:00.000Z", []);
  assert.strictEqual(mergeProduct(current, older, job(7, "2026-01-01T09:00:00.000Z")), current);
});
check("a snapshot event with no product still applies its job", () => {
  const current = product("2026-01-01T10:00:00.000Z", [img(1)]);
  const merged = mergeProduct(current, undefined, job(7, "2026-01-01T10:00:00.000Z"));
  assert.strictEqual(merged.job!.id, 7);
  assert.strictEqual(merged.images.length, 1, "images must survive a job-only update");
});

console.log("\nsummarizeProduct");
check("the cover is narrowed to what a catalog row draws", () => {
  const cover = summarizeProduct(product("2026-01-01T10:00:00.000Z", [img(1), img(2)])).coverImage!;
  assert.deepStrictEqual(Object.keys(cover).sort(), ["id", "isVideo", "thumbUrl", "url"],
    "a catalog row must not carry the full image, prompts and all");
});
check("a video cover says so, so the sidebar does not fall back to the video file", () => {
  const video = { ...img(1), isVideo: true, thumbUrl: "", url: "/uploads/1/clip.mp4" };
  assert.strictEqual(summarizeProduct(product("2026-01-01T10:00:00.000Z", [video])).coverImage!.isVideo, true);
});
check("the final-set image wins the cover slot over the older upload", () =>
  assert.strictEqual(
    summarizeProduct(product("2026-01-01T10:00:00.000Z", [img(1), img(2, true)])).coverImage!.id, 2));
check("no images means no cover", () =>
  assert.strictEqual(summarizeProduct(product("2026-01-01T10:00:00.000Z", [])).coverImage, null));

console.log("\nmergeSummary");
check("a stale row keeps the current one but takes the newer job", () => {
  const row = summarizeProduct(product("2026-01-01T10:05:00.000Z", [img(1, true), img(2)]));
  const stale = summarizeProduct(product("2026-01-01T10:00:00.000Z", [img(1)]));
  const merged = mergeSummary(row, stale, job(7, "2026-01-01T10:06:00.000Z"));
  assert.strictEqual(merged.imageCount, 2, "counts came from the stale row");
  assert.strictEqual(merged.finalSetCount, 1);
  assert.strictEqual(merged.job!.id, 7);
});
check("a job-only event (no row, as for an unwatched product) keeps the row", () => {
  const row = summarizeProduct(product("2026-01-01T10:00:00.000Z", [img(1, true), img(2)]));
  const merged = mergeSummary(row, undefined, job(7, "2026-01-01T10:06:00.000Z"));
  assert.strictEqual(merged.imageCount, 2);
  assert.strictEqual(merged.job!.id, 7);
});
check("identity is preserved when nothing moved (so memoized rows skip)", () => {
  const j = job(7, "2026-01-01T10:00:00.000Z");
  const row = summarizeProduct(product("2026-01-01T10:00:00.000Z", [img(1)], j));
  assert.strictEqual(mergeSummary(row, undefined, j), row);
});

console.log("\ninsertSummary / upsertSummary - catalog ordering");
const rows = [
  { ...summarizeProduct(product("x")), id: 30, createdAt: "2026-03-01T00:00:00.000Z" },
  { ...summarizeProduct(product("x")), id: 20, createdAt: "2026-02-01T00:00:00.000Z" },
  { ...summarizeProduct(product("x")), id: 10, createdAt: "2026-01-01T00:00:00.000Z" },
];
const ids = (l: typeof rows) => l.map((r) => r.id);
check("the highest id lands at the top", () =>
  assert.deepStrictEqual(ids(insertSummary(rows, { ...rows[0], id: 40 })), [40, 30, 20, 10]));
check("a middling id lands in the middle", () =>
  assert.deepStrictEqual(ids(insertSummary(rows, { ...rows[0], id: 25 })), [30, 25, 20, 10]));
check("the lowest id lands at the end", () =>
  assert.deepStrictEqual(ids(insertSummary(rows, { ...rows[0], id: 5 })), [30, 20, 10, 5]));
// The id is the supplier's product number, so a product imported today can sort
// anywhere - the creation date deliberately has no say in the order.
check("a newly created product with a low id still sorts by id", () =>
  assert.deepStrictEqual(
    ids(insertSummary(rows, { ...rows[0], id: 15, createdAt: "2026-12-01T00:00:00.000Z" })),
    [30, 20, 15, 10]
  ));
check("into an empty catalog", () =>
  assert.deepStrictEqual(ids(insertSummary([], rows[0])), [30]));
check("upsert replaces in place rather than duplicating", () => {
  const out = upsertSummary(rows, { ...rows[1], imageCount: 99 });
  assert.deepStrictEqual(ids(out), [30, 20, 10]);
  assert.strictEqual(out[1].imageCount, 99);
});
check("upsert of an unknown product inserts it", () =>
  assert.deepStrictEqual(ids(upsertSummary(rows, { ...rows[0], id: 40 })), [40, 30, 20, 10]));

console.log(`\n${passed} assertions passed.`);
