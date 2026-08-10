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
  productExists,
  createProduct,
  addImage,
  getImage,
  setImageFinalSet,
  deleteImage,
} from "./db/products.js";
import { getPublicSettings, updateSettings } from "./db/settings.js";
import { listActiveJobs } from "./db/jobs.js";
import {
  configureRunner,
  initRunner,
  enqueueIdentifyJob,
  stopJob,
  JobConflictError,
} from "./server/jobs/runner.js";
import { jobEvents } from "./server/jobs/events.js";

// Root folder that holds one subfolder per product, keyed by product id
// (titles are blank until the LLM step runs, so the id is the only stable,
// always-available folder key).
const UPLOADS_ROOT = path.join(process.cwd(), "uploads");
if (!fs.existsSync(UPLOADS_ROOT)) {
  fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
}

const getProductUploadDir = (productId: number | string) => {
  const dir = path.join(UPLOADS_ROOT, String(productId));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
};

const parseId = (value: string): number | null => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

// Never overwrite an existing file - if the name is taken, append " (1)", " (2)".
//
// Reservation is atomic: uploads run in parallel, so an existsSync-then-write
// check would let two files racing on the same name both settle on the same
// candidate, and the second INSERT would then trip uq_product_images_file.
// Creating with the "wx" flag claims the name at the filesystem level instead,
// and multer truncates the placeholder when it opens the file for writing.
const reserveFilename = (dir: string, originalName: string) => {
  const ext = path.extname(originalName);
  const base = path.basename(originalName, ext).replace(/[^a-zA-Z0-9_-]+/g, "_") || "image";

  let counter = 0;
  for (;;) {
    const candidate = counter === 0 ? `${base}${ext}` : `${base} (${counter})${ext}`;
    try {
      fs.closeSync(fs.openSync(path.join(dir, candidate), "wx"));
      return candidate;
    } catch (err: any) {
      if (err.code !== "EEXIST") throw err;
      counter += 1;
    }
  }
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

  // 1. List products
  app.get("/api/products", async (_req, res) => {
    try {
      res.json({ success: true, products: await listProducts() });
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

  // 3. Create product. A product is created when the user uploads images, and at
  // this stage it is nothing but an id - the body is intentionally ignored.
  app.post("/api/products", async (_req, res) => {
    try {
      const id = await createProduct();
      const product = await getProduct(id);
      res.json({ success: true, product });
    } catch (err: any) {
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

    const unsubscribe = jobEvents.onChange((event) => send("job", event));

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

  // --- DEFERRED routes -------------------------------------------------------
  // No product-level field beyond the title is stored yet, and product deletion
  // is not needed at this stage.
  app.put("/api/products/:id", notImplemented("Editing product details"));
  app.delete("/api/products/:id", notImplemented("Deleting products"));

  app.post("/api/products/:id/images", notImplemented("Adding an image by URL"));
  app.post("/api/products/:id/images/batch", notImplemented("Batch image import"));
  app.post("/api/products/:id/images/:imageId/improve", notImplemented("AI image improvement"));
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
