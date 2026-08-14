import "dotenv/config";
import express from "express";
import path from "path";
import fs from "fs";
import multer from "multer";
import { createServer as createViteServer } from "vite";
import { assertDbReachable, dbConfig } from "./db/pool.js";
import {
  listProducts,
  getProduct,
  getProductSummary,
  productExists,
  createProduct,
  addImage,
  getImage,
  setImageFinalSet,
  deleteImage,
  deleteProduct,
  applyImageImprovement,
  addProductTokens,
} from "./db/products.js";
import {
  getPublicSettings,
  updateSettings,
  getOpenAiKey,
  getImageModel,
} from "./db/settings.js";
import { listActiveJobs, getActiveJobForProduct } from "./db/jobs.js";
import {
  configureRunner,
  initRunner,
  enqueueIdentifyJob,
  stopJob,
  JobConflictError,
} from "./server/jobs/runner.js";
import { streamEvents, publishProductDeleted } from "./server/events.js";
// Uploads live here rather than in this file because the enrichment pipeline
// writes files too, and every writer needs the same atomic never-overwrite rule.
import {
  UPLOADS_ROOT,
  getProductUploadDir,
  reserveFilename,
} from "./server/uploads.js";
import {
  CallUsage,
  OpenAiError,
  improveImageWithPrompt,
} from "./server/jobs/openai.js";
import {
  normalizeToSquare,
  readImageFile,
  removeImageFile,
} from "./server/jobs/images.js";
import { getThumbnail, removeThumbnail } from "./server/thumbnails.js";

// Accepts a number as well as a string: ids arrive both from the URL and, for
// supplier-named imports, from a JSON body.
const parseId = (value: string | number): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/**
 * An optional non-negative integer query parameter. Distinguishes "absent"
 * (null - use the default) from "present but nonsense" (INVALID - a 400), which
 * a bare null cannot.
 */
const INVALID = Symbol("invalid");
const parseCount = (value: unknown, min: number): number | null | typeof INVALID => {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= min ? n : INVALID;
};

const uploadStorage = multer.diskStorage({
  destination: (req, _file, cb) => {
    cb(null, getProductUploadDir(req.params.id));
  },
  filename: (req, file, cb) => {
    try {
      const dir = getProductUploadDir(req.params.id);
      cb(null, reserveFilename(dir, file.originalname));
    } catch (err: any) {
      cb(err, "");
    }
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image files are allowed"));
    }
    cb(null, true);
  },
});

// DEFERRED: these capabilities describe data the schema does not carry yet
// (tags, colors, sizes, dimensions, WooCommerce sync, NasBridge results).
// The routes stay mounted and the UI keeps its buttons so the layout remains a
// reference, but they refuse rather than fabricating unpersistable state.
const notImplemented = (feature: string) => (_req: express.Request, res: express.Response) => {
  res.status(501).json({
    success: false,
    error: `${feature} is not available yet - it depends on product data that is not stored in the database at this stage.`,
  });
};

async function startServer() {
  const app = express();
  const PORT = 3000;

  try {
    await assertDbReachable();
    console.log(`Connected to MariaDB at ${dbConfig.host}:${dbConfig.port}/${dbConfig.database}`);
  } catch (err: any) {
    console.error(`Cannot reach MariaDB at ${dbConfig.host}:${dbConfig.port} - ${err.message}`);
    console.error("Check your .env DB_* settings, then run: npm run db:migrate");
    process.exit(1);
  }

  configureRunner({ uploadsRoot: UPLOADS_ROOT });
  await initRunner();

  app.use(express.json({ limit: "25mb" }));

  // Serve uploaded product images (uploads/<productId>/<filename>)
  app.use("/uploads", express.static(UPLOADS_ROOT));

  // Cached 96px crops for the catalog sidebar - see server/thumbnails.ts for why
  // these are built on demand rather than at upload time.
  app.get("/thumbs/:id/:filename", async (req, res) => {
    const id = parseId(req.params.id);
    // basename() is the traversal guard: the filename segment comes straight
    // off the URL, and this is the only thing standing between it and a path
    // join. Express has already decoded any %2e%2e by the time we see it.
    const filename = path.basename(req.params.filename);
    if (!id || !filename || filename.startsWith(".")) {
      return res.status(400).end();
    }

    try {
      const thumb = await getThumbnail(id, filename);
      if (!thumb) return res.status(404).end();

      // Safe to cache hard: a filename under uploads/ always refers to the same
      // bytes - nothing ever overwrites a file in place.
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.type("image/webp").sendFile(thumb);
    } catch (err: any) {
      console.error("Failed to serve thumbnail:", err);
      res.status(500).end();
    }
  });

  // 1. List products. Unpaged by default - see listProducts() for why the whole
  // catalog is a reasonable response, and why limit/offset exists anyway.
  app.get("/api/products", async (req, res) => {
    const limit = parseCount(req.query.limit, 1);
    const offset = parseCount(req.query.offset, 0);
    if (limit === INVALID || offset === INVALID) {
      return res
        .status(400)
        .json({ success: false, error: "limit and offset must be non-negative integers" });
    }

    try {
      const page = await listProducts({ limit, offset });
      res.json({ success: true, products: page.products, total: page.total });
    } catch (err: any) {
      console.error("Failed to list products:", err);
      res.status(500).json({ success: false, error: "Failed to load products" });
    }
  });

  // 2. Get single product
  app.get("/api/products/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: "Invalid product id" });

    try {
      const product = await getProduct(id);
      if (!product) {
        return res.status(404).json({ success: false, error: "Product not found" });
      }
      res.json({ success: true, product });
    } catch (err: any) {
      console.error("Failed to load product:", err);
      res.status(500).json({ success: false, error: "Failed to load product" });
    }
  });

  // 2b. Does this product id exist? The upload modal asks before it uploads, so
  // an import of a supplier folder that is already in the catalog can be refused
  // with a warning naming the clashing product rather than a bare id. Answers
  // from the summary query - no image rows - because this runs on every file drop.
  app.get("/api/products/:id/exists", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: "Invalid product id" });

    try {
      const product = await getProductSummary(id);
      res.json({ success: true, exists: product !== null, product });
    } catch (err: any) {
      console.error("Failed to check product:", err);
      res.status(500).json({ success: false, error: "Failed to check product" });
    }
  });

  // 3. Create product. A product is created when the user uploads images, and at
  // this stage it is nothing but an id.
  //
  // `id` is optional and comes from the supplier's filenames ("95 (3).png" ->
  // product 95); without it AUTO_INCREMENT picks one. The modal has already
  // checked the id is free, but that check and this insert are not one atomic
  // step - two tabs importing the same folder would both pass it - so the
  // duplicate key is what actually enforces it, and 409 is the real answer.
  app.post("/api/products", async (req, res) => {
    const requestedId = req.body?.id === undefined || req.body?.id === null
      ? null
      : parseId(req.body.id);
    if (req.body?.id !== undefined && req.body?.id !== null && !requestedId) {
      return res.status(400).json({ success: false, error: "Invalid product id" });
    }

    try {
      const id = await createProduct(requestedId);
      const product = await getProduct(id);
      res.json({ success: true, product });
    } catch (err: any) {
      if (err.code === "ER_DUP_ENTRY") {
        return res.status(409).json({
          success: false,
          error: `Product #${requestedId} already exists.`,
        });
      }
      console.error("Failed to create product:", err);
      res.status(500).json({ success: false, error: "Failed to create product" });
    }
  });

  // 4. Upload one image file into uploads/<id>/ and record it.
  // One file per request so the client can show true per-file progress.
  app.post("/api/products/:id/images/upload", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: "Invalid product id" });

    try {
      if (!(await productExists(id))) {
        return res.status(404).json({ success: false, error: "Product not found" });
      }
    } catch (err: any) {
      console.error("Failed to verify product:", err);
      return res.status(500).json({ success: false, error: "Failed to verify product" });
    }

    upload.single("image")(req, res, async (err: any) => {
      if (err) {
        return res.status(400).json({ success: false, error: err.message || "Upload failed" });
      }
      if (!req.file) {
        return res.status(400).json({ success: false, error: "No image file provided" });
      }

      try {
        await addImage(id, req.file.filename, "raw_supplier");
        const product = await getProduct(id);
        res.json({ success: true, product });
      } catch (dbErr: any) {
        // The file is already on disk but unreferenced - drop it so disk and DB agree.
        fs.rm(path.join(getProductUploadDir(id), req.file.filename), { force: true }, () => {});
        console.error("Failed to record uploaded image:", dbErr);
        res.status(500).json({ success: false, error: "Failed to record uploaded image" });
      }
    });
  });

  // 5. Update image. Only inFinalSet is persistable; tags/notes are DEFERRED.
  app.patch("/api/products/:id/images/:imageId", async (req, res) => {
    const id = parseId(req.params.id);
    const imageId = parseId(req.params.imageId);
    if (!id || !imageId) {
      return res.status(400).json({ success: false, error: "Invalid id" });
    }

    if (req.body.inFinalSet === undefined) {
      return res.status(400).json({
        success: false,
        error: "Only inFinalSet can be updated at this stage.",
      });
    }

    try {
      const updated = await setImageFinalSet(id, imageId, Boolean(req.body.inFinalSet));
      if (!updated) {
        return res.status(404).json({ success: false, error: "Image not found" });
      }
      res.json({ success: true, product: await getProduct(id) });
    } catch (err: any) {
      console.error("Failed to update image:", err);
      res.status(500).json({ success: false, error: "Failed to update image" });
    }
  });

  // 6. Delete image - removes the row and the file. Never touches the product.
  app.delete("/api/products/:id/images/:imageId", async (req, res) => {
    const id = parseId(req.params.id);
    const imageId = parseId(req.params.imageId);
    if (!id || !imageId) {
      return res.status(400).json({ success: false, error: "Invalid id" });
    }

    try {
      const image = await getImage(id, imageId);
      if (!image) {
        return res.status(404).json({ success: false, error: "Image not found" });
      }

      await deleteImage(id, imageId);

      // Row is gone; a missing file is the desired end state either way.
      await fs.promises
        .rm(path.join(UPLOADS_ROOT, String(id), image.filename), { force: true })
        .catch((fsErr) => console.error("Failed to remove image file:", fsErr));
      await removeThumbnail(id, image.filename);

      res.json({ success: true, product: await getProduct(id) });
    } catch (err: any) {
      console.error("Failed to delete image:", err);
      res.status(500).json({ success: false, error: "Failed to delete image" });
    }
  });

  // 7. Jobs.
  // Enqueue product identification. This is what the "Run" button calls, and what
  // the upload modal calls once a newly created product's files have all landed.
  app.post("/api/products/:id/jobs", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: "Invalid product id" });

    try {
      if (!(await productExists(id))) {
        return res.status(404).json({ success: false, error: "Product not found" });
      }
      const job = await enqueueIdentifyJob(id);
      res.json({ success: true, job });
    } catch (err: any) {
      if (err instanceof JobConflictError) {
        return res.status(409).json({ success: false, error: err.message });
      }
      console.error("Failed to enqueue job:", err);
      res.status(500).json({ success: false, error: "Failed to start job" });
    }
  });

  app.post("/api/jobs/:jobId/stop", async (req, res) => {
    const jobId = parseId(req.params.jobId);
    if (!jobId) return res.status(400).json({ success: false, error: "Invalid job id" });

    try {
      const job = await stopJob(jobId);
      if (!job) return res.status(404).json({ success: false, error: "Job not found" });
      res.json({ success: true, job });
    } catch (err: any) {
      console.error("Failed to stop job:", err);
      res.status(500).json({ success: false, error: "Failed to stop job" });
    }
  });

  // Live job status. One-directional server -> client, so SSE rather than a
  // websocket; EventSource also reconnects on its own.
  app.get("/api/jobs/stream", async (req, res) => {
    // Which product this client currently has open, if any. Job events for it
    // carry the full image list; every other event carries only the catalog
    // row. The browser re-opens the stream when the user navigates, which is
    // the only way an EventSource can change what it asked for.
    const watch = req.query.watch === undefined ? null : parseId(String(req.query.watch));

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Opening snapshot so a client that connects mid-job is immediately correct.
    try {
      send("snapshot", { jobs: await listActiveJobs() });
    } catch (err) {
      console.error("Failed to send job snapshot:", err);
    }

    // Each event keeps its own SSE event name, so the browser can attach one
    // listener per kind instead of switching on a field.
    //
    // Chained rather than fired directly: building the payload for the watched
    // product awaits a read, and without this a later event could be written
    // ahead of an earlier one. The browser merges by timestamp and would cope,
    // but a stream that reorders itself is not worth debugging later.
    let queue = Promise.resolve();
    const unsubscribe = streamEvents.onEvent((event) => {
      queue = queue
        .then(async () => {
          if (event.type === "product_deleted") {
            return send("product_deleted", { productId: event.productId });
          }
          // The full product goes only to the client that has it open; everyone
          // else gets the catalog row already in the event.
          if (watch !== null && event.event.productId === watch) {
            const product = await event.loadFull();
            return send("job", product ? { ...event.event, product } : event.event);
          }
          send("job", event.event);
        })
        .catch((err) => console.error("Failed to write SSE event:", err));
    });

    // Keeps intermediaries from dropping an idle connection.
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 25000);

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  });

  // 8. Settings. The API key is write-only: this never returns the stored value,
  // only whether one is set plus its last 4 characters.
  app.get("/api/settings", async (_req, res) => {
    try {
      res.json({ success: true, settings: await getPublicSettings() });
    } catch (err: any) {
      console.error("Failed to load settings:", err);
      res.status(500).json({ success: false, error: "Failed to load settings" });
    }
  });

  // Omit openAiKey to leave the stored key untouched; send null or "" to clear it.
  app.put("/api/settings", async (req, res) => {
    const { openAiKey, openAiModel, imageDeliveryMode } = req.body ?? {};

    if (openAiKey !== undefined && openAiKey !== null && typeof openAiKey !== "string") {
      return res.status(400).json({ success: false, error: "openAiKey must be a string or null" });
    }
    if (openAiModel !== undefined && typeof openAiModel !== "string") {
      return res.status(400).json({ success: false, error: "openAiModel must be a string" });
    }
    if (imageDeliveryMode !== undefined && typeof imageDeliveryMode !== "string") {
      return res
        .status(400)
        .json({ success: false, error: "imageDeliveryMode must be a string" });
    }

    try {
      const settings = await updateSettings({ openAiKey, openAiModel, imageDeliveryMode });
      res.json({ success: true, settings });
    } catch (err: any) {
      console.error("Failed to save settings:", err);
      res.status(500).json({ success: false, error: "Failed to save settings" });
    }
  });

  // 9. Delete product - permanently removes the product row (which cascades to
  // its images and jobs) and its uploads/<id> folder on disk. Refused while a
  // job is still active for the product, same as the job-start conflict check.
  app.delete("/api/products/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: "Invalid product id" });

    try {
      if (!(await productExists(id))) {
        return res.status(404).json({ success: false, error: "Product not found" });
      }

      const activeJob = await getActiveJobForProduct(id);
      if (activeJob) {
        return res.status(409).json({
          success: false,
          error: "Stop the running job before deleting this product.",
        });
      }

      await deleteProduct(id);
      // Announced as soon as the row is gone, ahead of the folder cleanup below:
      // every other open tab is still showing a product that no longer exists,
      // and nothing else would ever tell them.
      publishProductDeleted(id);

      // Row (and its images/jobs, via ON DELETE CASCADE) is gone; a missing
      // folder is the desired end state either way.
      await fs.promises
        .rm(path.join(UPLOADS_ROOT, String(id)), { recursive: true, force: true })
        .catch((fsErr) => console.error("Failed to remove product upload folder:", fsErr));

      res.json({ success: true });
    } catch (err: any) {
      console.error("Failed to delete product:", err);
      res.status(500).json({ success: false, error: "Failed to delete product" });
    }
  });

  // 10. Improve image - a manual, per-image edit driven by a user-typed prompt.
  // Unrelated to the automatic enrichment pipeline: no house prompt, no other
  // stage runs, and the result always overwrites the same image row rather than
  // adding a new one.
  app.post("/api/products/:id/images/:imageId/improve", async (req, res) => {
    const id = parseId(req.params.id);
    const imageId = parseId(req.params.imageId);
    if (!id || !imageId) {
      return res.status(400).json({ success: false, error: "Invalid id" });
    }

    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      return res.status(400).json({ success: false, error: "A prompt is required" });
    }

    try {
      const image = await getImage(id, imageId);
      if (!image) {
        return res.status(404).json({ success: false, error: "Image not found" });
      }

      const apiKey = await getOpenAiKey();
      if (!apiKey) {
        return res.status(400).json({
          success: false,
          error: "No OpenAI API key configured. Add one in System Settings.",
        });
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120_000);

      let bytes: Buffer;
      let usage: CallUsage;
      try {
        // Bytes off disk, not a URL: /v1/images/edits takes multipart file parts
        // and has no URL form, so the Image delivery mode setting does not apply
        // here. It still governs the research call, which does send URLs.
        const result = await improveImageWithPrompt({
          apiKey,
          imageModel: await getImageModel(),
          image: { bytes: readImageFile(id, image.filename), filename: image.filename },
          prompt,
          signal: controller.signal,
        });
        bytes = result.bytes;
        usage = result.usage;
      } finally {
        clearTimeout(timeout);
      }

      const baseName = path.basename(image.filename, path.extname(image.filename));
      const normalized = await normalizeToSquare(bytes, id, baseName);

      // Once a "Supplier Raw" / "Google Images" photo has been AI-edited it is no
      // longer the untouched original those badges promise, so reclassify it.
      // Images already flagged as AI-derived keep whatever source they had.
      const nextSource: "gpt_enhanced" | null =
        image.source === "raw_supplier" || image.source === "web_sourced"
          ? "gpt_enhanced"
          : null;

      try {
        await applyImageImprovement(id, imageId, {
          filename: normalized.filename,
          width: normalized.width,
          height: normalized.height,
          userPrompt: prompt,
          source: nextSource,
          durationMs: usage.durationMs,
          tokensUsed: usage.tokens,
        });
        await addProductTokens(id, usage.tokens);
      } catch (dbErr) {
        // The new file is orphaned if the DB write failed - clean it up.
        await removeImageFile(id, normalized.filename);
        throw dbErr;
      }

      await removeImageFile(id, image.filename);

      res.json({ success: true, product: await getProduct(id) });
    } catch (err: any) {
      console.error("Failed to improve image:", err);
      const message = err instanceof OpenAiError ? err.message : "Failed to improve image";
      res.status(500).json({ success: false, error: message });
    }
  });

  // --- DEFERRED routes -------------------------------------------------------
  // No product-level field beyond the title is stored yet.
  app.put("/api/products/:id", notImplemented("Editing product details"));

  app.post("/api/products/:id/images", notImplemented("Adding an image by URL"));
  app.post("/api/products/:id/images/batch", notImplemented("Batch image import"));
  app.post("/api/products/:id/ai-enhance-all", notImplemented("AI enhance all"));
  app.post("/api/products/:id/nasbridge-pipeline", notImplemented("The NasBridge pipeline"));
  app.post("/api/products/:id/auto-final-set", notImplemented("Auto final set curation"));

  app.get("/api/woocommerce/config", notImplemented("WooCommerce configuration"));
  app.post("/api/woocommerce/config", notImplemented("WooCommerce configuration"));
  app.post("/api/woocommerce/test-connection", notImplemented("WooCommerce connection testing"));
  app.post("/api/woocommerce/deliver/:id", notImplemented("WooCommerce delivery"));
  // ---------------------------------------------------------------------------

  // Serve static assets or Vite dev middleware
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`WooCommerce Automation Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
