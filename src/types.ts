export type ImageSource = 'raw_supplier' | 'gpt_enhanced' | 'nanobanana' | 'nasbridge';

export type ImageTag = 'main product' | 'lifestyle' | 'color grid' | 'size grid' | 'banner' | 'video' | 'NAS' | 'studio';

// DEFERRED fields below are declared but not backed by any database column yet.
// They stay in the types (rather than being deleted) so the existing layout can
// still be read and restored once each one is actually built out. Anything marked
// optional is currently always absent at runtime.

export interface ProductImage {
  id: number;
  productId: number;
  /** Bare filename on disk. Folder is always uploads/<productId>/. */
  filename: string;
  /** Derived server-side from productId + filename. */
  url: string;
  source: ImageSource;
  inFinalSet: boolean;
  createdAt: string;
  updatedAt: string;

  // DEFERRED: no column yet
  tags?: ImageTag[];
  promptUsed?: string;
  qualityScore?: number;
  notes?: string;
  width?: number;
  height?: number;
}

export interface ProductColor {
  id: string;
  name: string;
  hex: string;
}

export interface ProductDimensions {
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  weightKg: number;
}

export type ProductStatus = 'draft' | 'enhancing' | 'nasbridge_processed' | 'final_set_ready' | 'delivered';

export interface NasBridgeData {
  processedAt: string;
  aiRecommendedTitle: string;
  best5ImageIds: number[];
  enhancementNotes: string;
  suggestedTags: string[];
  originalScore?: number;
}

export interface WooSyncStatus {
  status: 'not_synced' | 'syncing' | 'synced' | 'failed';
  lastSyncedAt?: string;
  wooProductId?: number;
  wooUrl?: string;
  lastError?: string;
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface Job {
  id: number;
  productId: number;
  type: string;
  status: JobStatus;
  cancelRequested: boolean;
  /** For identify_product, the name the model returned. */
  result: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const isJobActive = (job?: Job | null): boolean =>
  job?.status === 'queued' || job?.status === 'running';

/** Pushed over SSE whenever a job changes state. */
export interface JobEvent {
  jobId: number;
  productId: number;
  status: JobStatus;
  error: string | null;
  /** The product's title after the change, so a success updates the name directly. */
  productTitle: string;
  job: Job;
}

export interface Product {
  id: number;
  /** Empty string until the LLM step fills it in. */
  title: string;
  images: ProductImage[];
  createdAt: string;
  updatedAt: string;
  /** Most recent background job for this product, if any. */
  job?: Job | null;

  // DEFERRED: no column yet
  sku?: string;
  originalSupplierTitle?: string;
  price?: number;
  regularPrice?: number;
  salePrice?: number;
  colors?: ProductColor[];
  sizes?: string[];
  dimensions?: ProductDimensions;
  category?: string;
  description?: string;
  shortDescription?: string;
  status?: ProductStatus;
  nasbridgeData?: NasBridgeData;
  wooSync?: WooSyncStatus;
}

export interface WooCommerceConfig {
  storeUrl: string;
  consumerKey: string;
  consumerSecret: string;
  autoPublish: boolean;
  targetCategory: string;
}
