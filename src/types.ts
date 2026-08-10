export type ImageSource = 'raw_supplier' | 'gpt_enhanced' | 'nanobanana' | 'nasbridge';

export type ImageTag = 'main product' | 'lifestyle' | 'color grid' | 'size grid' | 'banner' | 'video' | 'NAS' | 'studio';

export interface ProductImage {
  id: string;
  url: string;
  source: ImageSource;
  tags: ImageTag[];
  inFinalSet: boolean;
  createdAt: string;
  promptUsed?: string;
  qualityScore?: number; // 0-100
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
  best5ImageIds: string[];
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

export interface Product {
  id: string;
  sku: string;
  title: string;
  originalSupplierTitle: string;
  price: number;
  regularPrice?: number;
  salePrice?: number;
  colors: ProductColor[];
  sizes: string[];
  dimensions: ProductDimensions;
  category: string;
  description: string;
  shortDescription: string;
  status: ProductStatus;
  images: ProductImage[];
  nasbridgeData?: NasBridgeData;
  wooSync: WooSyncStatus;
  createdAt: string;
  updatedAt: string;
}

export interface WooCommerceConfig {
  storeUrl: string;
  consumerKey: string;
  consumerSecret: string;
  autoPublish: boolean;
  targetCategory: string;
}
