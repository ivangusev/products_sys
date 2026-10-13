import { Product, ProductImage } from "../../src/types.js";
import {
  MAX_DELIVERED_IMAGES,
  bannerImage,
  deliverableImages,
  deliveryName,
  externalIdFor,
  orderedDeliveryImages,
  primaryVideo,
} from "../../src/lib/delivery.js";

// The selectors deciding what goes are shared with the browser, so the tab's
// preview and the payload cannot disagree. Re-exported because callers here
// (the route, the runner) want them alongside the rest of this module.
export {
  MAX_DELIVERED_IMAGES,
  bannerImage,
  deliverableImages,
  externalIdFor,
  orderedDeliveryImages,
  primaryVideo,
};

// Publishing a product to the WooCommerce store, through its tdfai ingest API.
//
// The store does the slow half: it downloads our images, builds the product and
// writes the custom fields, then reports progress on a job of its own. So a
// delivery here is one create call followed by polling until the store says
// done or failed. Everything the store creates is a draft - a human reviews and
// publishes it - so nothing this file does is irreversible on its own.

export class DeliveryError extends Error {
  /** The store's error_code where it gave one, otherwise ours. */
  code: string;
  /** False for the 4xx cases the API documents as "fix the payload", which no
   *  amount of retrying will get past. */
  retryable: boolean;

  constructor(message: string, code = "local_error", retryable = false) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

const POLL_INTERVAL_MS = 5000;
/** The API's own guidance: typical completion is 30-90s, give up after ten minutes. */
const POLL_TIMEOUT_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Addressing
// ---------------------------------------------------------------------------

/** What a file is being sent as, which is all that distinguishes the stand-ins. */
export type MediaRole = "image" | "banner" | "video";

/**
 * Already-public files used in place of this product's own, when there is no
 * APP_URL for the store to fetch from.
 *
 * This is a testing affordance, not a fallback worth relying on: the store
 * receives a real, working delivery whose media is somebody else's. It exists so
 * the ingest API can be exercised from a machine with no public address, and
 * every delivery that uses it says so in its result.
 */
const PLACEHOLDER_MEDIA: Record<MediaRole, string> = {
  image: "https://ai.dealim.online/uploads/170/170%20(5).png",
  banner: "https://ai.dealim.online/uploads/170/170%20(2).png",
  video: "https://ai.dealim.online/uploads/170/170.mp4",
};

/** True when this process has no address to serve its own files from. */
export const usingPlaceholderMedia = (): boolean =>
  (process.env.APP_URL || "").trim() === "";

/**
 * The public URL the store will fetch one of our files from.
 *
 * Deliberately not imageToPublicUrl: that one additionally refuses private and
 * loopback hosts, because OpenAI reaches us from their own network. The store
 * may well be on the same LAN - the vendor's own documentation uses a .local
 * host - so a configured APP_URL only has to parse.
 *
 * With no APP_URL at all there is nothing to point the store at, so the file is
 * substituted for a public stand-in rather than the delivery being refused. A
 * malformed APP_URL still throws: that is a misconfiguration to fix, not an
 * invitation to quietly send someone else's pictures.
 */
export function deliveryFileUrl(
  productId: number,
  filename: string,
  role: MediaRole = "image"
): string {
  const base = (process.env.APP_URL || "").trim().replace(/\/+$/, "");

  if (!base) return PLACEHOLDER_MEDIA[role];

  try {
    new URL(base);
  } catch {
    throw new DeliveryError(`APP_URL is not a valid URL: ${base}`, "app_url_invalid");
  }

  return `${base}/uploads/${productId}/${encodeURIComponent(filename)}`;
}

// ---------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------

/**
 * The listing copy research already wrote. Its presence tells the store not to
 * run its own model over the product and to pick only the categories.
 */
export interface GeneratedContent {
  name: string;
  short_description: string;
  long_description: string;
  tags: string[];
  /** "1".."N" when the numbered Colors image is delivered; matched to the store's
   *  numbered colours. */
  color_options: string[];
  size_options: string[];
  /** One per entry of `images`, in the same order. */
  image_alts: string[];
}

export interface DeliveryPayload {
  external_id: string;
  name: string;
  images: string[];
  acf?: Record<string, string>;
  generated_content: GeneratedContent;
}

/**
 * The WordPress shortcode that embeds a video under the images.
 *
 * The store downloads whatever media URL it finds inside a WYSIWYG value and
 * rewrites the URL to its own copy, so ours is sent as-is. Dimensions are
 * included only when we actually recorded them - a `width=""` would be worse
 * than no attribute at all.
 */
export function videoShortcode(productId: number, video: ProductImage): string {
  const url = deliveryFileUrl(productId, video.filename, "video");
  // The recorded dimensions belong to our file, so they are only meaningful when
  // our file is the one being sent.
  const size =
    !usingPlaceholderMedia() && video.width && video.height
      ? ` width="${video.width}" height="${video.height}"`
      : "";
  return `[video${size} mp4="${url}"][/video]`;
}

export interface PayloadOptions {
  /**
   * Whether to include the `acf` object. False for a store that has no such
   * custom fields defined - see the store's own setting.
   */
  includeAcf?: boolean;
}

/**
 * Builds the create payload, or throws with a message naming what is missing.
 *
 * Refusing here rather than letting the store reject the request keeps the
 * failure legible: "this product has no Hebrew name" is actionable in a way that
 * a 400 from someone else's API is not.
 */
export function buildPayload(
  product: Product,
  opts: PayloadOptions = {}
): DeliveryPayload {
  const name = deliveryName(product);
  if (!name) {
    throw new DeliveryError(
      "This product has no name yet. Run research before delivering it.",
      "no_name"
    );
  }

  const ordered = orderedDeliveryImages(product);
  if (ordered.length === 0) {
    throw new DeliveryError(
      "The final set is empty, so there is nothing to deliver.",
      "no_images"
    );
  }

  // Products researched before the listing copy was written have none to send,
  // and the store would otherwise write its own - refused so it is re-researched.
  const research = product.research;
  if (!research?.longDescriptionHe?.trim() || !research.shortDescriptionHe?.trim()) {
    throw new DeliveryError(
      "This product has no descriptions yet. Run research again before delivering it.",
      "no_listing_copy"
    );
  }

  const images = ordered.map((img) => deliveryFileUrl(product.id, img.filename, "image"));

  // The colour numbers are the cells of our Colors image, so they are only sent
  // when that image goes with the product - otherwise nothing shows the shopper
  // which number is which colour.
  const sendsColorGrid = ordered.some((img) => img.kind === "color");
  const colorCount = research.colorVariants?.length ?? 0;

  const generated_content: GeneratedContent = {
    name,
    short_description: research.shortDescriptionHe,
    long_description: research.longDescriptionHe,
    tags: research.tagsHe ?? [],
    color_options: sendsColorGrid
      ? Array.from({ length: colorCount }, (_, i) => String(i + 1))
      : [],
    size_options: research.sizeOptions ?? [],
    image_alts: ordered.map((img) => img.altHe?.trim() || name),
  };

  const acf: Record<string, string> = {};

  // Skipped wholesale when the store does not take custom fields. The banner and
  // the video only exist in the payload as ACF values, so there is nowhere else
  // for them to go - the store gets the gallery and the name alone.
  if (opts.includeAcf !== false) {
    const banner = bannerImage(product);
    if (banner) acf.banner_image = deliveryFileUrl(product.id, banner.filename, "banner");

    const video = primaryVideo(product);
    if (video) acf.description_under_images = videoShortcode(product.id, video);
  }

  const payload: DeliveryPayload = {
    external_id: externalIdFor(product.id),
    name,
    images,
    generated_content,
  };
  // Omitted rather than sent empty: the field is optional, and an empty object
  // is a request for the store to do ACF work it has nothing to write.
  if (Object.keys(acf).length > 0) payload.acf = acf;

  return payload;
}

/** How many images the payload had to drop to fit the store's cap. */
export const droppedImageCount = (product: Product): number =>
  Math.max(0, deliverableImages(product).length - MAX_DELIVERED_IMAGES);

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export interface StoreAuth {
  siteUrl: string;
  username: string;
  appPassword: string;
}

const authHeader = (auth: StoreAuth) =>
  "Basic " + Buffer.from(`${auth.username}:${auth.appPassword}`).toString("base64");

const endpoint = (auth: StoreAuth, path: string) =>
  `${auth.siteUrl.replace(/\/+$/, "")}/wp-json/tdfai/v1${path}`;

/**
 * Turns a non-OK response into a DeliveryError carrying the store's own words.
 *
 * The API documents 4xx as "don't retry, fix the payload" and 503 as a
 * misconfiguration on their side worth trying again later, so that distinction
 * is preserved rather than flattened into one "it failed".
 */
async function toError(res: Response, fallback: string): Promise<DeliveryError> {
  let code = `http_${res.status}`;
  let message = fallback;

  try {
    const body: any = await res.json();
    if (body?.code) code = String(body.code);
    if (body?.message) message = String(body.message);
  } catch {
    // A non-JSON body (an HTML error page from a proxy, say) leaves the fallback.
  }

  if (res.status === 401 || res.status === 403) {
    message =
      `${message} - check the WordPress username and application password in ` +
      "System Settings, and that the account may edit products.";
  }

  return new DeliveryError(message, code, res.status === 503 || res.status >= 500);
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
  /** True when the store answered but the ingest plugin was not in its index. */
  pluginMissing: boolean;
}

/**
 * Checks a store's address and credentials without publishing anything.
 *
 * Two questions, because they fail for different reasons and the fix differs:
 * whether the ingest plugin is installed (the tdfai namespace appears in the
 * REST index, which needs no auth), and whether the application password is
 * accepted (/users/me under context=edit, which any authenticated account can
 * read about itself).
 *
 * Read-only throughout - nothing here creates or changes anything at the store.
 */
export async function testStoreConnection(
  auth: StoreAuth,
  signal?: AbortSignal
): Promise<ConnectionTest> {
  const root = auth.siteUrl.replace(/\/+$/, "");

  let index: any;
  try {
    const res = await fetch(`${root}/wp-json/`, { signal });
    if (!res.ok) {
      return {
        ok: false,
        message: `The store answered ${res.status} at /wp-json/. Check the URL and that the REST API is enabled.`,
        pluginMissing: false,
      };
    }
    index = await res.json();
  } catch (err: any) {
    return {
      ok: false,
      message: `Could not reach ${root}: ${err?.message ?? err}`,
      pluginMissing: false,
    };
  }

  const namespaces: string[] = Array.isArray(index?.namespaces)
    ? index.namespaces.map(String)
    : [];
  const pluginMissing = !namespaces.includes("tdfai/v1");

  let me: any;
  try {
    const res = await fetch(`${root}/wp-json/wp/v2/users/me?context=edit`, {
      headers: { Authorization: authHeader(auth) },
      signal,
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message:
          `The store rejected the credentials (${res.status}). Check the username and ` +
          "generate a fresh application password if in doubt.",
        pluginMissing,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        message: `The store answered ${res.status} when checking the account.`,
        pluginMissing,
      };
    }
    me = await res.json();
  } catch (err: any) {
    return {
      ok: false,
      message: `Could not check the account: ${err?.message ?? err}`,
      pluginMissing,
    };
  }

  const who = typeof me?.name === "string" && me.name ? me.name : auth.username;

  // A working login into a store with no ingest plugin is not a pass: the
  // delivery would get as far as a 404 on the very first call.
  if (pluginMissing) {
    return {
      ok: false,
      message:
        `Signed in as ${who}, but this store has no tdfai/v1 endpoints - the ingest ` +
        "plugin is not installed or not active there.",
      pluginMissing: true,
    };
  }

  return { ok: true, message: `Connected as ${who}. Ingest endpoints found.`, pluginMissing: false };
}

export interface CreateResult {
  jobId: number;
  productId: number | null;
  status: string;
  /** True when the store recognised the external_id and replayed an earlier job. */
  alreadyExisted: boolean;
}

/** POST /products - queues the product at the store. */
export async function createRemoteProduct(
  auth: StoreAuth,
  payload: DeliveryPayload,
  signal: AbortSignal
): Promise<CreateResult> {
  const res = await fetch(endpoint(auth, "/products"), {
    method: "POST",
    headers: {
      Authorization: authHeader(auth),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) throw await toError(res, `The store refused the product (${res.status})`);

  const body: any = await res.json();
  const jobId = Number(body?.job_id);
  if (!Number.isFinite(jobId)) {
    throw new DeliveryError(
      "The store accepted the product but returned no job id, so there is nothing to poll.",
      "no_job_id"
    );
  }

  return {
    jobId,
    productId: Number.isFinite(Number(body?.product_id)) ? Number(body.product_id) : null,
    status: typeof body?.status === "string" ? body.status : "queued",
    // 202 is a fresh job; 200 means the external_id was already known and this
    // is the original job replayed back at us.
    alreadyExisted: res.status === 200,
  };
}

export interface JobState {
  status: string;
  productId: number | null;
  editUrl: string | null;
  errorCode: string;
  errorMessage: string;
  mediaImported: number;
  mediaFailed: string[];
}

/** GET /jobs/:id - one poll. */
export async function getRemoteJob(
  auth: StoreAuth,
  jobId: number,
  signal: AbortSignal
): Promise<JobState> {
  const res = await fetch(endpoint(auth, `/jobs/${jobId}`), {
    headers: { Authorization: authHeader(auth) },
    signal,
  });

  if (!res.ok) throw await toError(res, `Could not read the store's job (${res.status})`);

  const body: any = await res.json();
  return {
    status: typeof body?.status === "string" ? body.status : "queued",
    productId: Number.isFinite(Number(body?.product_id)) ? Number(body.product_id) : null,
    editUrl: typeof body?.edit_url === "string" ? body.edit_url : null,
    errorCode: typeof body?.error_code === "string" ? body.error_code : "",
    errorMessage: typeof body?.error_message === "string" ? body.error_message : "",
    mediaImported: Number(body?.media?.imported) || 0,
    mediaFailed: Array.isArray(body?.media?.failed) ? body.media.failed.map(String) : [],
  };
}

/**
 * Polls the store's job to completion.
 *
 * `onProgress` fires only when the reported status actually changes, so a
 * two-minute import writes one row and broadcasts one event rather than
 * twenty-four identical ones.
 *
 * Only 'done' and 'failed' end the loop. A status this build has not seen is
 * treated as still in progress, because the store owns that vocabulary and may
 * add a step without telling us.
 */
export async function pollUntilFinished(
  auth: StoreAuth,
  jobId: number,
  opts: {
    signal: AbortSignal;
    checkCancelled: () => Promise<void>;
    onProgress: (state: JobState) => Promise<void>;
  }
): Promise<JobState> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let lastStatus = "";

  for (;;) {
    await opts.checkCancelled();

    const state = await getRemoteJob(auth, jobId, opts.signal);

    if (state.status !== lastStatus) {
      lastStatus = state.status;
      await opts.onProgress(state);
    }

    if (state.status === "done" || state.status === "failed") return state;

    if (Date.now() >= deadline) {
      throw new DeliveryError(
        `The store was still "${state.status}" after 10 minutes. The product may ` +
          `still appear there - check job ${jobId} before delivering again.`,
        "poll_timeout",
        true
      );
    }

    await sleep(POLL_INTERVAL_MS, opts.signal);
  }
}

/** Interruptible delay - a stop must not wait out the full poll interval. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

const abortError = () => Object.assign(new Error("Aborted"), { name: "AbortError" });
