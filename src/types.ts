/**
 * Where an image came from.
 * - raw_supplier  the file the user uploaded, untouched
 * - raw_video     a video the user uploaded. Not an image, and deliberately its
 *                 own source: every pipeline stage selects 'raw_supplier', so a
 *                 video is excluded from research, enhancement and generation
 *                 without any of them needing to know videos exist.
 * - normalized    sharp-processed copy of a supplier image - same pixels, squared
 * - gpt_enhanced  gpt-image-2 redraw of a supplier image - repainted
 * - web_sourced   harvested online and verified as the same product
 * - gpt_created   newly generated marketing image
 * nanobanana/nasbridge remain for old rows and the deferred pipelines.
 */
export type ImageSource =
  | 'raw_supplier'
  | 'raw_video'
  | 'normalized'
  | 'gpt_enhanced'
  | 'web_sourced'
  | 'gpt_created'
  | 'nanobanana'
  | 'nasbridge';

/**
 * What a generated image depicts. Null on images that are just the product.
 *
 * 'size' and 'installation' are no longer produced - the pipeline makes one
 * banner kind ('feature') rather than four specialised ones. They stay in the
 * union because `kind` is a VARCHAR and rows written before the change still
 * carry those values; KIND_LABELS still renders them.
 *
 * 'color' is produced again, but conditionally rather than as part of the fixed
 * mix: only when research actually sees the product in more than one colour in
 * the supplier photos. See ProductResearch.colorVariants.
 */
export type ImageKind =
  | 'main'
  | 'lifestyle'
  | 'product_use'
  | 'feature'
  /** Lifestyle photo carrying a problem-to-solution headline and a call to action. */
  | 'nasbanner'
  | 'size'
  | 'color'
  | 'installation';

/**
 * The kinds the budgeted marketing mix cycles through, in the order it makes them.
 *
 * 'nasbanner' is deliberately NOT here. It is made exactly once per product,
 * outside this cycle - see planNasBanner. Adding it here would mean a budget of
 * eight produced two of them.
 */
export const GENERATED_KINDS: ImageKind[] = ['feature', 'product_use', 'lifestyle'];

export const KIND_LABELS: Record<ImageKind, string> = {
  main: 'Main',
  lifestyle: 'Lifestyle',
  product_use: 'In use',
  feature: 'Feature',
  nasbanner: 'NAS banner',
  size: 'Size',
  color: 'Colors',
  installation: 'Installation',
};

/**
 * Kind values written under an older name, mapped to what that kind is called now.
 *
 * 'nasbanner' was 'solution'. Migration 013 rewrites the stored rows, but `kind`
 * is a VARCHAR with no constraint behind it, so a row can still arrive spelled the
 * old way - from a database the migration has not been run against yet, or from a
 * backup restored later. Mapping on read means one name reaches the rest of the
 * code, so the label, the tag and the "already has one" check in planNasBanner all
 * treat an old image as the banner it is.
 */
const RENAMED_KINDS: Record<string, ImageKind> = {
  solution: 'nasbanner',
};

/** The current name for a stored `kind`. Unknown values pass through untouched. */
export const normalizeKind = (kind: string | null): ImageKind | null =>
  kind == null ? null : RENAMED_KINDS[kind] ?? (kind as ImageKind);

export type ImageTag =
  | 'main product'
  | 'lifestyle'
  | 'color grid'
  | 'size grid'
  | 'banner'
  | 'video'
  | 'NAS'
  | 'studio'
  /** Found by web search. Not checked against the supplier photos. */
  | 'web search';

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
  /** A cached 96px square crop, built on demand. For list views only - anything
   *  the user actually looks at should use `url`. On a video this crops the
   *  poster frame, so nothing ever asks sharp to decode an mp4. Empty string
   *  when a video has no poster. */
  thumbUrl: string;
  /** True when this row is a video rather than an image: `url` points at a
   *  playable file that no <img> can draw, and the still to show instead is
   *  `posterUrl`. Derived server-side from `source`. */
  isVideo: boolean;
  /** Full-size key frame extracted from a video at upload time. Null on images,
   *  and on videos whose frame could not be extracted. */
  posterUrl: string | null;
  source: ImageSource;
  inFinalSet: boolean;
  /** The image WooCommerce publishes first. At most one per product, and always
   *  one of the final set. False on every row until the user picks one - the
   *  workspace derives a default rather than storing it up front. */
  isFeatured: boolean;
  createdAt: string;
  updatedAt: string;

  /** What a generated image depicts. Null for plain product shots. */
  kind: ImageKind | null;
  /** Categorization tags. Set by the pipeline; empty on raw uploads. */
  tags: ImageTag[];
  /** The supplier image this was derived from, so variants can be paired. */
  derivedFromId: number | null;
  /** Page a web-sourced image was harvested from. Provenance is always auditable. */
  originUrl: string | null;
  /** Hebrew alt text - the Hebrew product name for generated images. */
  altHe: string | null;
  width: number | null;
  height: number | null;
  /** The generation prompt, kept so prompts can be tuned against results. */
  promptUsed: string | null;
  /** The user's free-text instruction from the "Improve Image" button, if
   *  they've ever used it on this image. Null otherwise - kept separate from
   *  promptUsed so a prompt note only shows up on images someone deliberately
   *  improved, not every image the automatic pipeline touched. */
  userPrompt: string | null;
  /** Wall-clock ms of the AI call that produced this image, including any
   *  rate-limit retries. Null on uploads and on rows written before this was
   *  recorded. */
  durationMs: number | null;
  /** total_tokens the AI call reported. Null when there was no AI call, or the
   *  API returned no usage - which is not the same as 0. */
  tokensUsed: number | null;

  // DEFERRED: no column yet
  qualityScore?: number;
  notes?: string;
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

/**
 * How far a delivery to the store has got.
 *
 * All but 'sending' are the ingest API's own words, reported back verbatim.
 * 'sending' is ours, covering the window between starting the create call and
 * the store having a status of its own. Only 'done' and 'failed' are terminal -
 * a status this build has never seen is treated as still in progress rather
 * than as an error, because the remote side owns this vocabulary.
 */
export type DeliveryStatus =
  | 'sending'
  | 'queued'
  | 'importing_media'
  | 'generating'
  | 'applying'
  | 'acf'
  | 'done'
  | 'failed';

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  sending: 'Sending to the store',
  queued: 'Queued at the store',
  importing_media: 'Importing images',
  generating: 'Generating the product',
  applying: 'Applying product data',
  acf: 'Writing custom fields',
  done: 'Delivered',
  failed: 'Failed',
};

export const isDeliveryFinished = (status: string): boolean =>
  status === 'done' || status === 'failed';

/**
 * A WooCommerce store products can be delivered to.
 *
 * The application password is never part of this - the server reports only that
 * one is stored, plus its last 4 characters, the same as the OpenAI key.
 */
export interface WpSite {
  id: number;
  /** Display name, shown in the deliver dropdown. Defaults to the hostname. */
  name: string;
  /** Store root, no trailing slash, e.g. "https://shop.example.com". */
  siteUrl: string;
  /** The WordPress account publishing runs as. Not a secret, so sent in full. */
  username: string;
  appPasswordSet: boolean;
  /** Last 4 characters of the stored application password. Empty when unset. */
  appPasswordHint: string;
  /**
   * Whether the payload's `acf` object - the NAS banner and the video shortcode -
   * goes to this store. Off for a store whose theme has no such fields, which
   * would ignore them anyway.
   */
  sendAcf: boolean;
  /** Preselected for a product that has never been delivered. At most one. */
  isDefault: boolean;
  /** A disabled store stays configured but is not offered as a destination. */
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** True when the store has everything it needs to be published to. */
export const isSiteDeliverable = (site: WpSite): boolean =>
  site.isEnabled && Boolean(site.siteUrl) && Boolean(site.username) && site.appPasswordSet;

/** What this system knows about the product's counterpart in the store. */
export interface ProductDelivery {
  /** The idempotency key the store dedupes on: "pms-<product id>". */
  externalId: string;
  /**
   * Which store this delivery went to. There is one delivery row per product,
   * so this is the last store it was sent to - and null once that store has
   * been deleted, or on a row that predates stores having ids.
   */
  siteId: number | null;
  /** The store's name as it is now, for display. Null when the store is gone. */
  siteName: string | null;
  status: DeliveryStatus | string;
  /** The store's ids, unrelated to anything here. Null until it accepts the post. */
  remoteJobId: number | null;
  remoteProductId: number | null;
  /** Where a human goes to review and publish. The product is created as a draft
   *  and stays one until they do. */
  editUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  mediaImported: number;
  /** Images the store could not download. Can be non-empty on a delivery that
   *  otherwise succeeded, so it is worth showing either way. */
  mediaFailed: string[];
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/**
 * The three stages of an enrichment run, in order.
 *
 * 'harvest' and 'normalize' collected images from web search and are gone, but
 * finished job rows in the database still carry those stage names, so they stay
 * listed here and keep their labels - dropping them would leave the history of
 * older runs rendering a blank stage.
 */
export type JobStage =
  | 'research'
  | 'harvest'
  | 'normalize'
  | 'enhance'
  | 'generate';

export const STAGE_LABELS: Record<JobStage, string> = {
  research: 'Researching product',
  harvest: 'Collecting web images',
  normalize: 'Optimizing web images',
  enhance: 'Enhancing supplier photos',
  generate: 'Generating new images',
};

/**
 * What a job row's `type` says the run is.
 *
 * A free VARCHAR column rather than an enum, so these are the values written now
 * rather than the only ones that can appear: 'identify_product' is what rows
 * predating the pipeline carry, and they still render.
 *
 * Each stage of the pipeline can also be run on its own, which is what all but
 * the first two are: the same stage code, queued by itself. Shared with the
 * browser because the type is what tells the progress tracker which of its steps
 * a running job belongs to.
 */
export const JOB_ENRICH_PRODUCT = 'enrich_product';
export const JOB_IDENTIFY_PRODUCT = 'identify_product';
export const JOB_RESEARCH = 'research_product';
export const JOB_ENHANCE = 'enhance_images';
export const JOB_GENERATE = 'generate_images';
export const JOB_NAS_BANNER = 'generate_nasbanner';
/** Publishing to the store. Not a pipeline stage - it produces no image and
 *  spends no tokens, but it runs through the same queue so it survives a closed
 *  tab, reports progress, and cannot overlap a run that is still changing the
 *  product it would deliver. */
export const JOB_DELIVER = 'deliver_product';

/**
 * What a caller asks to run, and the job type it queues.
 *
 * The API speaks these short names (`POST /api/products/:id/jobs?run=enhance`)
 * rather than job types, so the wire stays readable and the stored type stays an
 * implementation detail. 'all' is the whole pipeline - what the Run button does.
 */
export type JobRun = 'all' | 'research' | 'enhance' | 'generate' | 'banner';

/**
 * The steps that can lose an image without failing: they draw pictures one at a
 * time, and a refusal or a timeout on one of them costs that picture alone.
 * Research produces text, so it has nothing per-image to lose.
 */
export const WARNABLE_STEPS = ['enhance', 'generate', 'banner'] as const;

export type WarnableStep = (typeof WARNABLE_STEPS)[number];

/** How many images each step lost the last time it ran. Absent key = none. */
export type PipelineWarnings = Partial<Record<WarnableStep, number>>;

export const JOB_TYPE_BY_RUN: Record<JobRun, string> = {
  all: JOB_ENRICH_PRODUCT,
  research: JOB_RESEARCH,
  enhance: JOB_ENHANCE,
  generate: JOB_GENERATE,
  banner: JOB_NAS_BANNER,
};

export const isJobRun = (value: string): value is JobRun => value in JOB_TYPE_BY_RUN;

export interface Job {
  id: number;
  productId: number;
  /** One of the JOB_* values above, or an older string from a historic row. */
  type: string;
  /** Which store a delivery job is for. Null on every other job type. */
  siteId: number | null;
  status: JobStatus;
  /** Which stage is running now. Null before the first stage / after finishing. */
  stage: JobStage | null;
  /** Position within the stage, e.g. 2 of 5. Both 0 when the stage has no items. */
  stageIndex: number;
  stageTotal: number;
  cancelRequested: boolean;
  /** A short human summary of what the run produced. */
  result: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const isJobActive = (job?: Job | null): boolean =>
  job?.status === 'queued' || job?.status === 'running';

/**
 * Pushed over SSE whenever a job changes state or advances a stage.
 *
 * Carries more than the job because the pipeline adds images as it goes, so the
 * browser needs the new rows too - but in two tiers, because a run emits one of
 * these on every stage tick and it goes to every connected client:
 *
 *  - `summary` is the catalog row, and always present. Small.
 *  - `product` is the full detail, every image included, and is sent only to a
 *    client that asked to watch this particular product (see `?watch=` on
 *    /api/jobs/stream). Nobody else has anywhere to display it.
 */
export interface JobEvent {
  jobId: number;
  productId: number;
  status: JobStatus;
  error: string | null;
  job: Job;
  /** Null when the product has been deleted out from under a running job. */
  summary: ProductSummary | null;
  /** Present only for the product this client is watching. */
  product?: Product;
}

/**
 * One colour version of a product, as seen in the supplier photographs.
 *
 * The order of the list is the numbering in the generated colour grid: the first
 * entry is cell 1. It is therefore the mapping between a number printed on that
 * image and the colour a customer would be choosing.
 */
export interface ColorVariant {
  /** Plain English colour name, e.g. "mustard yellow". */
  name: string;
  /** 0-based index into the supplier photos of the shot showing this colour.
   *  Several colours can share one index when a single photo shows them all. */
  imageIndex: number;
}

/** What the research stage established about the product. Stored as one JSON column. */
export interface ProductResearch {
  brand: string;
  modelCode: string;
  /** Recorded for reference only - nothing gates on it. */
  confidence: 'high' | 'medium' | 'low';
  searchQueryUsed: string;
  sourceUrls: string[];
  /** Colour versions visible in the supplier photos. Empty when the product only
   *  appears in one colour, and absent on rows written before this was recorded. */
  colorVariants?: ColorVariant[];
  /** How the product physically looks, as the model that saw the photos described
   *  it. Feeds the image prompts; absent on rows written before it was stored. */
  appearance?: string;
  /** What the product does, in one sentence. Absent on rows researched before the
   *  banner started needing it - see runResearchIfMissing, which re-researches
   *  rather than making a banner without it. */
  primaryFunction?: string;
  /** Where, by whom and how it is really used. Decides the setting of a banner. */
  usageContext?: string;
  /** Verified selling points in English, for the image model to work from. */
  keyFeatures?: string[];
  /** The same points in Hebrew, lettered onto the banner verbatim. */
  keyFeaturesHe?: string[];
  /** The Hebrew banner headline, written at research time rather than by the
   *  image model - which was fluent about nothing in particular. */
  headlineHe?: string;
  /** Index into the supplier photos of the clearest one, used as the reference a
   *  generated image is drawn from. Absent on older rows. */
  bestImageIndex?: number;
  /** The store listing copy, in Hebrew, sent to WordPress as `generated_content`.
   *  Absent on rows researched before it was written - delivery refuses those.
   *  Short description, tags and sizes can be edited in Product Specs & Colors;
   *  a new research run overwrites the edits. */
  shortDescriptionHe?: string;
  /** HTML. */
  longDescriptionHe?: string;
  tagsHe?: string[];
  /** Sizes a shopper chooses between. Empty for a product sold in one size. */
  sizeOptions?: string[];
}

/** The listing fields a person may edit by hand. */
export interface ListingEdits {
  shortDescriptionHe?: string;
  tagsHe?: string[];
  sizeOptions?: string[];
}

export interface Product {
  id: number;
  /** Empty string until the LLM step fills it in. */
  title: string;
  /** Hebrew translation of the title. Empty until the research stage runs.
   *  Carries the "1+1" tail while `dealOnePlusOne` is on - see src/lib/deal.ts. */
  titleHe: string;
  /** Sold two-for-one. Puts the offer on the end of the Hebrew name and tells the
   *  NAS banner to sell the deal rather than the single product. */
  dealOnePlusOne: boolean;
  /** Null until the research stage runs. */
  research: ProductResearch | null;
  /** How many images each pipeline step lost the last time it ran. Empty when
   *  every step produced everything it set out to. */
  pipelineWarnings: PipelineWarnings;
  /** Every token spent on this product across all runs, research included. */
  tokensUsed: number;
  images: ProductImage[];
  createdAt: string;
  updatedAt: string;
  /** Most recent background job for this product, if any. */
  job?: Job | null;
  /** The store counterpart, once a delivery has been attempted. Null before that. */
  delivery: ProductDelivery | null;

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

/**
 * What the sidebar's product catalog needs - everything about a product except
 * its full image list, so listing 1000 products doesn't mean loading (and
 * re-loading, on every SSE reconnect) every image row for every one of them.
 * The full `Product`, images included, is fetched separately per-product only
 * once it is actually opened - see `getProduct` / `GET /api/products/:id`.
 */
export interface ProductSummary {
  id: number;
  title: string;
  titleHe: string;
  createdAt: string;
  updatedAt: string;
  job?: Job | null;
  /** The final-set pick if there is one, else the oldest upload. Null for a
   *  product with no images yet. */
  coverImage: CoverImage | null;
  imageCount: number;
  finalSetCount: number;
}

/**
 * Just enough of an image to draw a catalog row.
 *
 * Deliberately not a ProductImage: that carries the generation prompt, the
 * user's improve instruction, provenance URL, dimensions and cost - none of
 * which is on screen in a 48px thumbnail, and all of which was being sent a
 * thousand times over on every catalog load.
 */
export interface CoverImage {
  id: number;
  url: string;
  thumbUrl: string;
  /** A product whose only asset is a video gets a video cover. The row has to
   *  know, because `url` is then unusable as an <img> fallback. */
  isVideo: boolean;
}

/**
 * Whether this asset is something the enrichment pipeline can work from.
 *
 * The Run button is gated on it, so a product holding nothing but videos does
 * not start a run that has no photograph to identify, enhance or draw from.
 */
export const isPipelineInput = (image: { source: ImageSource }): boolean =>
  image.source === 'raw_supplier';
