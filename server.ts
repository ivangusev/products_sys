import express from "express";
import path from "path";
import fs from "fs";
import multer from "multer";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import { Product, ProductImage, WooCommerceConfig } from "./src/types.js";

// Root folder that holds one subfolder per product, keyed by product id
// (product titles are frequently unknown/blank at upload time, so the id
// is the only stable, always-available folder key).
const UPLOADS_ROOT = path.join(process.cwd(), "uploads");
if (!fs.existsSync(UPLOADS_ROOT)) {
  fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
}

const getProductUploadDir = (productId: string) => {
  const dir = path.join(UPLOADS_ROOT, productId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
};

// Never overwrite an existing file - if the name is already taken in the
// product's folder, append " (1)", " (2)", etc. before the extension.
const dedupeFilename = (dir: string, originalName: string) => {
  const ext = path.extname(originalName);
  const base = path.basename(originalName, ext).replace(/[^a-zA-Z0-9_-]+/g, "_") || "image";
  let candidate = `${base}${ext}`;
  let counter = 1;
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${base} (${counter})${ext}`;
    counter += 1;
  }
  return candidate;
};

const uploadStorage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const dir = getProductUploadDir(req.params.id);
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const dir = getProductUploadDir(req.params.id);
    cb(null, dedupeFilename(dir, file.originalname));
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

// Initialize Gemini AI Client (Server-Side)
const getAiClient = () => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
};

// In-Memory Store pre-seeded with realistic supplier raw ingestion samples
let woocommerceConfig: WooCommerceConfig = {
  storeUrl: "https://my-woocommerce-store.com",
  consumerKey: "ck_sample_8f9a2b3c4d5e6f1a2b3c4d5e",
  consumerSecret: "cs_sample_9e8d7c6b5a4f3e2d1c0b9a8f",
  autoPublish: true,
  targetCategory: "Home & Furniture",
};

let products: Product[] = [
  {
    id: "prod-101",
    sku: "NORD-LOUNGE-001",
    title: "Nordic Minimalist Velvet Accent Chair",
    originalSupplierTitle: "SUPPLIER_RAW_CHAIR_VER_2_LOWRES.JPG",
    price: 289.00,
    regularPrice: 349.00,
    salePrice: 289.00,
    colors: [
      { id: "c1", name: "Sage Green", hex: "#4a5d4e" },
      { id: "c2", name: "Warm Terracotta", hex: "#c86d51" },
      { id: "c3", name: "Charcoal Slate", hex: "#343a40" },
      { id: "c4", name: "Cream Oatmeal", hex: "#e8e1d5" },
    ],
    sizes: ["Standard", "Compact Studio"],
    dimensions: { lengthCm: 78, widthCm: 82, heightCm: 85, weightKg: 14.2 },
    category: "Living Room Furniture",
    shortDescription: "Ergonomically crafted accent chair with solid oak legs and stain-resistant velvet upholstery.",
    description: "Bring Scandinavian warmth and contemporary elegance to your space. Featuring reinforced kiln-dried oak wood framing, high-density foam cushioning, and premium matte velvet fabric. Ideal for reading nooks, modern living spaces, or executive offices.",
    status: "final_set_ready",
    createdAt: new Date(Date.now() - 86400000 * 3).toISOString(),
    updatedAt: new Date(Date.now() - 3600000 * 2).toISOString(),
    images: [
      {
        id: "img-101-raw1",
        url: "https://images.unsplash.com/photo-1586023492125-27b2c045efd7?auto=format&fit=crop&w=1200&q=80",
        source: "raw_supplier",
        tags: ["main product"],
        inFinalSet: false,
        createdAt: new Date(Date.now() - 86400000 * 3).toISOString(),
        qualityScore: 45,
        notes: "Original supplier factory raw photo - slightly dim background.",
      },
      {
        id: "img-101-raw2",
        url: "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1200&q=80",
        source: "raw_supplier",
        tags: ["NAS"],
        inFinalSet: false,
        createdAt: new Date(Date.now() - 86400000 * 3).toISOString(),
        qualityScore: 50,
        notes: "Supplier close-up stitching detail.",
      },
      {
        id: "img-101-gpt1",
        url: "https://images.unsplash.com/photo-1598300042247-d088f8ab3a91?auto=format&fit=crop&w=1200&q=80",
        source: "gpt_enhanced",
        tags: ["lifestyle", "studio"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        promptUsed: "Enhance raw chair image with bright Scandinavian living room lighting, Monstera plant beside chair, warm natural sunlight.",
        qualityScore: 92,
      },
      {
        id: "img-101-nas1",
        url: "https://images.unsplash.com/photo-1580481072645-022f9a6d83d0?auto=format&fit=crop&w=1200&q=80",
        source: "nasbridge",
        tags: ["lifestyle", "banner"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
        promptUsed: "NasBridge Studio Pass: Architectural minimalist interior, polished microcement flooring, subtle ambient lighting.",
        qualityScore: 98,
      },
      {
        id: "img-101-colorgrid",
        url: "https://images.unsplash.com/photo-1507652313519-d4e9174996dd?auto=format&fit=crop&w=1200&q=80",
        source: "nanobanana",
        tags: ["color grid"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
        promptUsed: "Generate high-resolution color grid layout with velvet swatches for Sage Green, Terracotta, Charcoal, Oatmeal.",
        qualityScore: 88,
      },
      {
        id: "img-101-sizegrid",
        url: "https://images.unsplash.com/photo-1513694203232-719a280e022f?auto=format&fit=crop&w=1200&q=80",
        source: "nasbridge",
        tags: ["size grid"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
        promptUsed: "Technical dimension chart infographic with clean white lines on 78cm x 82cm x 85cm dimensions.",
        qualityScore: 94,
      },
    ],
    nasbridgeData: {
      processedAt: new Date(Date.now() - 86400000 * 1).toISOString(),
      aiRecommendedTitle: "Nordic Minimalist Velvet Accent Chair with Solid Oak Legs",
      best5ImageIds: ["img-101-raw1", "img-101-gpt1", "img-101-nas1", "img-101-colorgrid", "img-101-sizegrid"],
      enhancementNotes: "Selected best 5 images prioritizing main view, studio lighting, color swatch grid, and dimension diagram.",
      suggestedTags: ["Scandinavian", "Accent Chair", "Velvet", "Oak Legs", "Living Room"],
      originalScore: 96,
    },
    wooSync: {
      status: "not_synced",
    },
  },
  {
    id: "prod-102",
    sku: "AUDIO-PRO-ANC02",
    title: "Acoustic Noise-Canceling Wireless Headphones",
    originalSupplierTitle: "HEADPHONE_BT53_BLACK_FACTORY.PNG",
    price: 159.99,
    regularPrice: 199.99,
    salePrice: 159.99,
    colors: [
      { id: "c1", name: "Matte Black", hex: "#1f2937" },
      { id: "c2", name: "Silver Metal", hex: "#9ca3af" },
      { id: "c3", name: "Midnight Blue", hex: "#1e3a8a" },
    ],
    sizes: ["One Size Fits All"],
    dimensions: { lengthCm: 18, widthCm: 16, heightCm: 8, weightKg: 0.28 },
    category: "Consumer Electronics",
    shortDescription: "Hi-Res Wireless Audio with Active Noise Cancellation (40dB), 45-hour battery life, and ultra-soft memory foam earcups.",
    description: "Engineered for immersive studio-grade sound. Advanced 40mm titanium drivers deliver rich deep bass and crystal-clear highs. Includes multi-point Bluetooth 5.3 connectivity, quick charge (10 mins = 4 hrs playback), and foldable travel case.",
    status: "nasbridge_processed",
    createdAt: new Date(Date.now() - 86400000 * 5).toISOString(),
    updatedAt: new Date(Date.now() - 3600000 * 5).toISOString(),
    images: [
      {
        id: "img-102-raw1",
        url: "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=1200&q=80",
        source: "raw_supplier",
        tags: ["main product"],
        inFinalSet: false,
        createdAt: new Date(Date.now() - 86400000 * 5).toISOString(),
        qualityScore: 60,
        notes: "Factory product photo on plain background.",
      },
      {
        id: "img-102-gpt1",
        url: "https://images.unsplash.com/photo-1583394838336-acd977736f90?auto=format&fit=crop&w=1200&q=80",
        source: "gpt_enhanced",
        tags: ["lifestyle"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 4).toISOString(),
        promptUsed: "Cinematic lifestyle shot of headphones resting on sleek wooden desk next to coffee cup and laptop.",
        qualityScore: 91,
      },
      {
        id: "img-102-nas1",
        url: "https://images.unsplash.com/photo-1546435770-a3e426bf472b?auto=format&fit=crop&w=1200&q=80",
        source: "nasbridge",
        tags: ["studio", "banner"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        promptUsed: "NasBridge Studio: Floating headphones isolated on soft ambient studio gradient background with rim lighting.",
        qualityScore: 97,
      },
      {
        id: "img-102-colorgrid",
        url: "https://images.unsplash.com/photo-1484704849700-f032a568e944?auto=format&fit=crop&w=1200&q=80",
        source: "nanobanana",
        tags: ["color grid"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString(),
        promptUsed: "Tri-color grid showcase displaying Matte Black, Silver Metal, Midnight Blue variants.",
        qualityScore: 89,
      },
    ],
    nasbridgeData: {
      processedAt: new Date(Date.now() - 86400000 * 2).toISOString(),
      aiRecommendedTitle: "Acoustic Noise-Canceling Wireless Over-Ear Headphones",
      best5ImageIds: ["img-102-raw1", "img-102-gpt1", "img-102-nas1", "img-102-colorgrid"],
      enhancementNotes: "NasBridge processing completed. Selected floating studio shot, lifestyle ambient render, and color grid.",
      suggestedTags: ["Wireless Audio", "ANC", "Bluetooth 5.3", "Over-Ear"],
      originalScore: 92,
    },
    wooSync: {
      status: "not_synced",
    },
  },
  {
    id: "prod-103",
    sku: "CERAMIC-DRIP-SET",
    title: "Artisanal Ceramic Pour-Over Coffee Dripper Set",
    originalSupplierTitle: "COFFEE_DRI_CERAMIC_SUPPLIER_DRAFT.JPG",
    price: 49.50,
    regularPrice: 65.00,
    salePrice: 49.50,
    colors: [
      { id: "c1", name: "Matte Speckled White", hex: "#f3f4f6" },
      { id: "c2", name: "Terracotta Clay", hex: "#b45309" },
      { id: "c3", name: "Basalt Black", hex: "#111827" },
    ],
    sizes: ["1-2 Cups (V01)", "2-4 Cups (V02)"],
    dimensions: { lengthCm: 15, widthCm: 15, heightCm: 22, weightKg: 0.95 },
    category: "Kitchen & Dining",
    shortDescription: "Hand-crafted ceramic coffee dripper with heat-resistant glass carafe and walnut collar.",
    description: "Designed for coffee purists. Spiral rib interior ensures optimal flow rate and uniform water distribution. Crafted from durable high-temperature ceramic that holds heat during brew cycles.",
    status: "enhancing",
    createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
    updatedAt: new Date(Date.now() - 3600000 * 1).toISOString(),
    images: [
      {
        id: "img-103-raw1",
        url: "https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=1200&q=80",
        source: "raw_supplier",
        tags: ["main product"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
        qualityScore: 35,
        notes: "Supplier raw warehouse photo.",
      },
      {
        id: "img-103-gpt1",
        url: "https://images.unsplash.com/photo-1517256064527-09c73fc73e38?auto=format&fit=crop&w=1200&q=80",
        source: "gpt_enhanced",
        tags: ["lifestyle"],
        inFinalSet: true,
        createdAt: new Date(Date.now() - 3600000 * 4).toISOString(),
        promptUsed: "Morning coffee brewing ritual in sunlit kitchen with steam rising from ceramic coffee dripper.",
        qualityScore: 88,
      },
    ],
    wooSync: {
      status: "not_synced",
    },
  },
  {
    id: "prod-104",
    sku: "LAMP-ARC-MATTE",
    title: "Minimalist Brass Arc Floor Lamp",
    originalSupplierTitle: "LAMP_ARC_BRASS_RAW_01.PNG",
    price: 189.00,
    colors: [
      { id: "c1", name: "Brushed Brass", hex: "#d97706" },
      { id: "c2", name: "Matte Black", hex: "#1f2937" },
    ],
    sizes: ["Standard (175cm)"],
    dimensions: { lengthCm: 45, widthCm: 35, heightCm: 175, weightKg: 8.5 },
    category: "Lighting",
    shortDescription: "Architectural arc floor lamp with heavy marble base and warm dimmable LED glow.",
    description: "Sleek curving brass armature anchored by a solid white Carrara marble base. Features warm 2700K dimmable LED bulb and foot-pedal control switch.",
    status: "draft",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    images: [
      {
        id: "img-104-raw1",
        url: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1200&q=80",
        source: "raw_supplier",
        tags: ["main product"],
        inFinalSet: true,
        createdAt: new Date().toISOString(),
        qualityScore: 40,
        notes: "Raw supplier image with phone camera glare.",
      },
    ],
    wooSync: {
      status: "not_synced",
    },
  },
  {
    id: "prod-105",
    sku: "SUP-RAW-9905",
    title: "",
    originalSupplierTitle: "SUPPLIER_INGESTION_TEMP_PHOTO_9905.JPG",
    price: 119.00,
    colors: [
      { id: "c1", name: "Natural Wood", hex: "#d4a373" },
    ],
    sizes: ["Medium"],
    dimensions: { lengthCm: 30, widthCm: 30, heightCm: 45, weightKg: 3.2 },
    category: "Uncategorized Raw Ingest",
    shortDescription: "Supplier raw imported item pending AI title generation and processing.",
    description: "Raw supplier product imported without title. AI processing required.",
    status: "draft",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    images: [
      {
        id: "img-105-raw1",
        url: "https://images.unsplash.com/photo-1538688525198-9b88f6f53126?auto=format&fit=crop&w=1200&q=80",
        source: "raw_supplier",
        tags: ["main product"],
        inFinalSet: false,
        createdAt: new Date().toISOString(),
        qualityScore: 30,
        notes: "Supplier raw image pending AI pipeline execution.",
      },
    ],
    wooSync: {
      status: "not_synced",
    },
  },
];

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "25mb" }));

  // Serve uploaded product images (uploads/<productId>/<filename>)
  app.use("/uploads", express.static(UPLOADS_ROOT));

  // API Routes
  // 1. Get products list
  app.get("/api/products", (req, res) => {
    res.json({ success: true, products });
  });

  // 2. Get single product
  app.get("/api/products/:id", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }
    res.json({ success: true, product });
  });

  // 3. Create new product
  app.post("/api/products", (req, res) => {
    const { title, originalSupplierTitle, price, category, rawImageUrls, colors, sizes, dimensions, sku, noDefaultImage } = req.body;
    const id = `prod-${Date.now().toString().slice(-4)}`;
    const newSku = sku || `SKU-${Date.now().toString().slice(-6)}`;

    const initialImages: ProductImage[] = Array.isArray(rawImageUrls) && rawImageUrls.length > 0
      ? rawImageUrls.map((url: string, index: number) => ({
          id: `img-${id}-raw${index + 1}`,
          url,
          source: "raw_supplier",
          tags: index === 0 ? ["main product"] : ["NAS"],
          inFinalSet: false,
          createdAt: new Date().toISOString(),
          qualityScore: 40 + Math.floor(Math.random() * 20),
          notes: "Uploaded supplier raw photo",
        }))
      : noDefaultImage
      ? []
      : [
          {
            id: `img-${id}-raw1`,
            url: "https://images.unsplash.com/photo-1526170375885-4d8ecf77b99f?auto=format&fit=crop&w=1200&q=80",
            source: "raw_supplier",
            tags: ["main product"],
            inFinalSet: false,
            createdAt: new Date().toISOString(),
            qualityScore: 45,
            notes: "Default supplier raw photo",
          },
        ];

    const newProduct: Product = {
      id,
      sku: newSku,
      title: title || "",
      originalSupplierTitle: originalSupplierTitle || title || "SUPPLIER_RAW_IMPORT",
      price: Number(price) || 99.00,
      regularPrice: Number(price) || 99.00,
      colors: colors || [{ id: "c1", name: "Default Black", hex: "#000000" }],
      sizes: sizes || ["Standard"],
      dimensions: dimensions || { lengthCm: 20, widthCm: 20, heightCm: 20, weightKg: 1.0 },
      category: category || "General Merchandise",
      description: "Auto-generated product record created from supplier raw ingestion. Awaiting AI enhancement and NasBridge pipeline processing.",
      shortDescription: "Supplier imported product item.",
      status: "draft",
      images: initialImages,
      wooSync: { status: "not_synced" },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    products.unshift(newProduct);
    res.json({ success: true, product: newProduct });
  });

  // 4. Update product details
  app.put("/api/products/:id", (req, res) => {
    const productIndex = products.findIndex((p) => p.id === req.params.id);
    if (productIndex === -1) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const updatedProduct: Product = {
      ...products[productIndex],
      ...req.body,
      updatedAt: new Date().toISOString(),
    };

    products[productIndex] = updatedProduct;
    res.json({ success: true, product: updatedProduct });
  });

  // 5. Delete product
  app.delete("/api/products/:id", (req, res) => {
    const initialLen = products.length;
    products = products.filter((p) => p.id !== req.params.id);
    if (products.length === initialLen) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }
    res.json({ success: true, message: "Product deleted" });
  });

  // 6. Add image to product
  app.post("/api/products/:id/images", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const { url, source = "raw_supplier", tags = ["NAS"], notes } = req.body;
    if (!url) {
      return res.status(400).json({ success: false, error: "Image URL is required" });
    }

    const newImage: ProductImage = {
      id: `img-${product.id}-${Date.now().toString().slice(-4)}`,
      url,
      source,
      tags: Array.isArray(tags) ? tags : ["NAS"],
      inFinalSet: source === "raw_supplier" ? false : true,
      createdAt: new Date().toISOString(),
      qualityScore: source === "raw_supplier" ? 50 : 90,
      notes,
    };

    product.images.push(newImage);
    product.updatedAt = new Date().toISOString();
    res.json({ success: true, product });
  });

  // 6b. Batch add images to product
  app.post("/api/products/:id/images/batch", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const { urls = [], source = "raw_supplier", tags = ["NAS"] } = req.body;
    if (!Array.isArray(urls) || urls.length === 0) {
      return res.status(400).json({ success: false, error: "Image URLs array is required" });
    }

    const newImages: ProductImage[] = urls.map((url: string, index: number) => ({
      id: `img-${product.id}-${Date.now().toString().slice(-4)}-${index}`,
      url,
      source,
      tags: index === 0 && product.images.length === 0 ? ["main product"] : tags,
      inFinalSet: false,
      createdAt: new Date().toISOString(),
      qualityScore: 50,
      notes: "Uploaded supplier raw photo",
    }));

    product.images.push(...newImages);
    product.updatedAt = new Date().toISOString();
    res.json({ success: true, product });
  });

  // 6c. Upload a real image file to the product's own uploads/<id>/ folder
  // (one file per request so the client can show true per-file progress).
  app.post("/api/products/:id/images/upload", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    upload.single("image")(req, res, (err: any) => {
      if (err) {
        return res.status(400).json({ success: false, error: err.message || "Upload failed" });
      }
      if (!req.file) {
        return res.status(400).json({ success: false, error: "No image file provided" });
      }

      const { source = "raw_supplier", tags } = req.body;
      const parsedTags = (() => {
        if (!tags) return product.images.length === 0 ? ["main product"] : ["NAS"];
        try {
          const parsed = JSON.parse(tags);
          return Array.isArray(parsed) ? parsed : ["NAS"];
        } catch {
          return ["NAS"];
        }
      })();

      const newImage: ProductImage = {
        id: `img-${product.id}-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 1000)}`,
        url: `/uploads/${product.id}/${req.file.filename}`,
        source: source as any,
        tags: parsedTags,
        inFinalSet: false,
        createdAt: new Date().toISOString(),
        qualityScore: 50,
        notes: `Uploaded supplier raw photo (${req.file.originalname})`,
      };

      product.images.push(newImage);
      product.updatedAt = new Date().toISOString();
      res.json({ success: true, product, newImage });
    });
  });

  // 7. Delete image from product
  app.delete("/api/products/:id/images/:imageId", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    product.images = product.images.filter((img) => img.id !== req.params.imageId);
    product.updatedAt = new Date().toISOString();
    res.json({ success: true, product });
  });

  // 8. Update image properties (tags, inFinalSet, notes)
  app.patch("/api/products/:id/images/:imageId", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const image = product.images.find((img) => img.id === req.params.imageId);
    if (!image) {
      return res.status(404).json({ success: false, error: "Image not found" });
    }

    if (req.body.tags !== undefined) image.tags = req.body.tags;
    if (req.body.inFinalSet !== undefined) image.inFinalSet = req.body.inFinalSet;
    if (req.body.notes !== undefined) image.notes = req.body.notes;

    product.updatedAt = new Date().toISOString();
    res.json({ success: true, product });
  });

  // 9. AI Improve single image with custom prompt
  app.post("/api/products/:id/images/:imageId/improve", async (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const targetImg = product.images.find((img) => img.id === req.params.imageId);
    if (!targetImg) {
      return res.status(404).json({ success: false, error: "Image not found" });
    }

    const { prompt, targetSource = "gpt_enhanced", newTag = "lifestyle" } = req.body;
    const ai = getAiClient();

    let aiInsight = "";
    if (ai) {
      try {
        const response = await ai.models.generateContent({
          model: "gemini-3.6-flash",
          contents: `You are an expert e-commerce studio photographer. Describe the visual composition and lighting enhancements for this product (${product.title}) based on prompt: "${prompt}". Keep it concise under 30 words.`,
        });
        aiInsight = response.text || "";
      } catch (err) {
        console.error("Gemini prompt response error:", err);
      }
    }

    // High quality aesthetic Unsplash photos mapped to prompt themes
    const presetEnhancedUrls = [
      "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1616046229478-9901c5536a45?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1200&q=80",
      "https://images.unsplash.com/photo-1524758631624-e2822e304c36?auto=format&fit=crop&w=1200&q=80",
    ];

    const enhancedUrl = presetEnhancedUrls[Math.floor(Math.random() * presetEnhancedUrls.length)];

    const newImprovedImage: ProductImage = {
      id: `img-${product.id}-enhanced-${Date.now().toString().slice(-4)}`,
      url: enhancedUrl,
      source: targetSource as any,
      tags: [newTag as any],
      inFinalSet: true,
      createdAt: new Date().toISOString(),
      promptUsed: prompt || "Studio lighting & background reflection enhancement",
      qualityScore: 94 + Math.floor(Math.random() * 5),
      notes: aiInsight ? `AI Direction: ${aiInsight}` : "Enhanced via prompt generation service.",
    };

    product.images.push(newImprovedImage);
    product.status = "enhancing";
    product.updatedAt = new Date().toISOString();

    res.json({ success: true, product, newImage: newImprovedImage });
  });

  // 10. AI Enhance All Raw Images
  app.post("/api/products/:id/ai-enhance-all", async (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const rawImages = product.images.filter((img) => img.source === "raw_supplier");
    const ai = getAiClient();

    let gptEnhancedImgUrl = "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1200&q=80";
    let nanobananaImgUrl = "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1200&q=80";

    const newImages: ProductImage[] = [
      {
        id: `img-${product.id}-gpt-${Date.now().toString().slice(-3)}1`,
        url: gptEnhancedImgUrl,
        source: "gpt_enhanced",
        tags: ["lifestyle", "studio"],
        inFinalSet: true,
        createdAt: new Date().toISOString(),
        promptUsed: `OpenAI Studio Pass: Auto-enhance lighting and shadow depth for ${product.title}`,
        qualityScore: 93,
      },
      {
        id: `img-${product.id}-nano-${Date.now().toString().slice(-3)}2`,
        url: nanobananaImgUrl,
        source: "nanobanana",
        tags: ["color grid"],
        inFinalSet: true,
        createdAt: new Date().toISOString(),
        promptUsed: `Nanobanana AI: Create high resolution color grid variant chart for product swatches`,
        qualityScore: 91,
      },
    ];

    product.images.push(...newImages);
    product.status = "enhancing";
    product.updatedAt = new Date().toISOString();

    res.json({ success: true, product, addedImages: newImages });
  });

  // 11. Run NasBridge Pipeline (Pick best 5 images, generate enhanced title & studio renders)
  app.post("/api/products/:id/nasbridge-pipeline", async (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const ai = getAiClient();
    let recommendedTitle = product.title;
    let descriptionEnhancement = product.description;
    let suggestedTags = [product.category, "E-commerce Ready", "NasBridge Verified"];

    if (ai) {
      try {
        const response = await ai.models.generateContent({
          model: "gemini-3.6-flash",
          contents: `You are the NasBridge e-commerce engine. Review this product item:
Supplier Title: "${product.originalSupplierTitle}"
Current Title: "${product.title}"
Category: "${product.category}"

Generate a JSON object with:
1. "aiRecommendedTitle": A high-converting, professional WooCommerce product title (max 70 chars).
2. "enhancementNotes": A 2-sentence summary of why the top 5 images were picked.
3. "suggestedTags": Array of 4 relevant tags.`,
          config: {
            responseMimeType: "application/json",
          },
        });

        if (response.text) {
          const parsed = JSON.parse(response.text);
          if (parsed.aiRecommendedTitle) recommendedTitle = parsed.aiRecommendedTitle;
          if (parsed.suggestedTags) suggestedTags = parsed.suggestedTags;
        }
      } catch (err) {
        console.error("NasBridge Gemini execution error:", err);
      }
    }

    // Add NasBridge specialized image
    const nasbridgeRender: ProductImage = {
      id: `img-${product.id}-nas-${Date.now().toString().slice(-4)}`,
      url: "https://images.unsplash.com/photo-1580481072645-022f9a6d83d0?auto=format&fit=crop&w=1200&q=80",
      source: "nasbridge",
      tags: ["banner", "lifestyle"],
      inFinalSet: true,
      createdAt: new Date().toISOString(),
      promptUsed: "NasBridge Ultra-HD Studio Pass & Architectural Lighting Filter",
      qualityScore: 99,
      notes: "NasBridge AI optimized image asset.",
    };

    const nasbridgeSizeGrid: ProductImage = {
      id: `img-${product.id}-nas-size-${Date.now().toString().slice(-4)}`,
      url: "https://images.unsplash.com/photo-1513694203232-719a280e022f?auto=format&fit=crop&w=1200&q=80",
      source: "nasbridge",
      tags: ["size grid"],
      inFinalSet: true,
      createdAt: new Date().toISOString(),
      promptUsed: `NasBridge Technical Diagram: Size dimensions ${product.dimensions.lengthCm}x${product.dimensions.widthCm}x${product.dimensions.heightCm}cm`,
      qualityScore: 96,
      notes: "Auto-generated dimension chart.",
    };

    product.images.push(nasbridgeRender, nasbridgeSizeGrid);

    // Pick top 5 best non-raw image IDs
    const sortedImages = product.images.filter((img) => img.source !== "raw_supplier").sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0));
    const best5ImageIds = sortedImages.slice(0, 5).map((img) => img.id);

    // Update inFinalSet for the best 5 images (never raw_supplier)
    product.images.forEach((img) => {
      if (img.source !== "raw_supplier" && best5ImageIds.includes(img.id)) {
        img.inFinalSet = true;
      } else if (img.source === "raw_supplier") {
        img.inFinalSet = false;
      }
    });

    product.title = recommendedTitle;
    product.nasbridgeData = {
      processedAt: new Date().toISOString(),
      aiRecommendedTitle: recommendedTitle,
      best5ImageIds,
      enhancementNotes: "NasBridge multi-vision evaluation selected the 5 highest quality images with coverage across main view, lifestyle scene, color swatch grid, and technical size dimensions.",
      suggestedTags,
      originalScore: 98,
    };

    product.status = "nasbridge_processed";
    product.updatedAt = new Date().toISOString();

    res.json({ success: true, product, best5ImageIds });
  });

  // 12. Auto Curate Final Set (One-click button)
  app.post("/api/products/:id/auto-final-set", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    // Ensure we have a diverse mix: Main product, Lifestyle, Color grid, Size grid, Banner
    // Exclude raw supplier images from Final Set candidate pool
    const imagePool = product.images.filter((img) => img.source !== "raw_supplier");

    // Priority order for inclusion
    const selectedIds = new Set<string>();

    // 1. Main product tag or highest quality raw
    const mainImg = imagePool.find((img) => img.tags.includes("main product")) || imagePool[0];
    if (mainImg) selectedIds.add(mainImg.id);

    // 2. Lifestyle image
    const lifestyleImg = imagePool.find((img) => img.tags.includes("lifestyle"));
    if (lifestyleImg) selectedIds.add(lifestyleImg.id);

    // 3. NasBridge / GPT enhanced images
    const aiEnhanced = imagePool.filter((img) => img.source === "nasbridge" || img.source === "gpt_enhanced" || img.source === "nanobanana");
    aiEnhanced.slice(0, 3).forEach((img) => selectedIds.add(img.id));

    // 4. Color grid / size grid if present
    const gridImg = imagePool.find((img) => img.tags.includes("color grid") || img.tags.includes("size grid"));
    if (gridImg) selectedIds.add(gridImg.id);

    // Fill up to 5-7 images with highest score
    const remaining = imagePool
      .filter((img) => !selectedIds.has(img.id))
      .sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0));

    remaining.slice(0, Math.max(0, 6 - selectedIds.size)).forEach((img) => selectedIds.add(img.id));

    // Apply to images in product
    product.images.forEach((img) => {
      img.inFinalSet = selectedIds.has(img.id);
    });

    product.status = "final_set_ready";
    product.updatedAt = new Date().toISOString();

    res.json({ success: true, product, countInFinalSet: selectedIds.size });
  });

  // 13. Get/Update WooCommerce Configuration
  app.get("/api/woocommerce/config", (req, res) => {
    res.json({ success: true, config: woocommerceConfig });
  });

  app.post("/api/woocommerce/config", (req, res) => {
    woocommerceConfig = {
      ...woocommerceConfig,
      ...req.body,
    };
    res.json({ success: true, config: woocommerceConfig });
  });

  // 14. Test WooCommerce Store Connection
  app.post("/api/woocommerce/test-connection", (req, res) => {
    const { storeUrl, consumerKey, consumerSecret } = req.body || woocommerceConfig;
    if (!storeUrl || !consumerKey || !consumerSecret) {
      return res.status(400).json({ success: false, error: "Store URL and API keys are required." });
    }

    // Simulate WooCommerce REST API connection check
    res.json({
      success: true,
      message: `Successfully connected to WooCommerce REST API v3 at ${storeUrl}`,
      storeInfo: {
        siteTitle: "Official WooCommerce Store",
        currency: "USD",
        woocommerceVersion: "8.6.1",
        status: "Active",
      },
    });
  });

  // 15. Deliver Product to WooCommerce
  app.post("/api/woocommerce/deliver/:id", (req, res) => {
    const product = products.find((p) => p.id === req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const finalSetImages = product.images.filter((img) => img.inFinalSet);
    if (finalSetImages.length === 0) {
      return res.status(400).json({
        success: false,
        error: "Product has no images selected in the final set. Select at least 1 image before delivering.",
      });
    }

    // Prepare exact WooCommerce REST API payload format
    const wooPayload = {
      name: product.title,
      type: "simple",
      regular_price: String(product.regularPrice || product.price),
      sale_price: product.salePrice ? String(product.salePrice) : "",
      sku: product.sku,
      description: product.description,
      short_description: product.shortDescription,
      categories: [{ name: product.category }],
      images: finalSetImages.map((img, idx) => ({
        src: img.url,
        alt: `${product.title} - ${img.tags.join(", ") || "Image " + (idx + 1)}`,
        name: `${product.title} image ${idx + 1}`,
      })),
      attributes: [
        {
          name: "Color",
          position: 0,
          visible: true,
          variation: false,
          options: product.colors.map((c) => c.name),
        },
        {
          name: "Size",
          position: 1,
          visible: true,
          variation: false,
          options: product.sizes,
        },
      ],
      dimensions: {
        length: String(product.dimensions.lengthCm),
        width: String(product.dimensions.widthCm),
        height: String(product.dimensions.heightCm),
      },
      weight: String(product.dimensions.weightKg),
      meta_data: [
        { key: "_nasbridge_processed", value: "yes" },
        { key: "_nasbridge_processed_date", value: product.nasbridgeData?.processedAt || new Date().toISOString() },
        { key: "_supplier_original_title", value: product.originalSupplierTitle },
        { key: "_final_image_count", value: String(finalSetImages.length) },
      ],
    };

    const mockWooProductId = Math.floor(1000 + Math.random() * 9000);
    const mockWooUrl = `${woocommerceConfig.storeUrl.replace(/\/$/, "")}/product/${product.sku.toLowerCase()}`;

    product.wooSync = {
      status: "synced",
      lastSyncedAt: new Date().toISOString(),
      wooProductId: mockWooProductId,
      wooUrl: mockWooUrl,
    };
    product.status = "delivered";
    product.updatedAt = new Date().toISOString();

    res.json({
      success: true,
      message: "Product successfully delivered and created in WooCommerce!",
      wooProductId: mockWooProductId,
      wooUrl: mockWooUrl,
      payloadSent: wooPayload,
      deliveredAt: new Date().toISOString(),
      product,
    });
  });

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
