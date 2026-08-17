import assert from "assert";
import {
  MAX_DELIVERED_IMAGES,
  bannerImage,
  deliverableImages,
  deliveryName,
  externalIdFor,
  orderedDeliveryImages,
  primaryVideo,
} from "./delivery.js";
import { deriveFeaturedImage } from "./featuredImage.js";
import { Product, ProductImage, ImageKind, ImageSource } from "../types.js";

// What reaches the store, and in what order. These selectors decide the payload
// AND the preview the user approves, so a change here is visible in both.

interface ImgOpts {
  source?: ImageSource;
  inFinalSet?: boolean;
  isFeatured?: boolean;
  isVideo?: boolean;
  kind?: ImageKind | null;
  derivedFromId?: number | null;
}

const img = (id: number, opts: ImgOpts = {}): ProductImage =>
  ({
    id,
    productId: 1,
    filename: `${id}.jpg`,
    url: "",
    thumbUrl: "",
    posterUrl: null,
    source: opts.source ?? "gpt_created",
    isVideo: opts.isVideo ?? false,
    inFinalSet: opts.inFinalSet ?? false,
    isFeatured: opts.isFeatured ?? false,
    kind: opts.kind ?? null,
    derivedFromId: opts.derivedFromId ?? null,
    tags: [],
    originUrl: null,
    altHe: null,
    width: null,
    height: null,
    promptUsed: null,
    userPrompt: null,
    durationMs: null,
    tokensUsed: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }) as ProductImage;

const product = (images: ProductImage[], over: Partial<Product> = {}): Product =>
  ({
    id: 7,
    title: "Window Vacuum",
    titleHe: "שואב חלונות",
    research: null,
    tokensUsed: 0,
    images,
    delivery: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  }) as Product;

const ids = (list: ProductImage[]) => list.map((i) => i.id);

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
};

console.log("externalIdFor - the store's idempotency key");
check("is derived from the product id, so a retry never duplicates", () =>
  assert.strictEqual(externalIdFor(7), "pms-7"));

console.log("\ndeliverableImages - what is eligible at all");
check("raw supplier uploads are inputs, not deliverables", () =>
  assert.deepStrictEqual(
    ids(deliverableImages(product([
      img(1, { source: "raw_supplier", inFinalSet: true }),
      img(2, { inFinalSet: true }),
    ]))),
    [2]
  ));
check("videos never enter the gallery", () =>
  assert.deepStrictEqual(
    ids(deliverableImages(product([
      img(1, { source: "raw_video", isVideo: true, inFinalSet: true }),
      img(2, { inFinalSet: true }),
    ]))),
    [2]
  ));
check("unstarred images are left behind", () =>
  assert.deepStrictEqual(
    ids(deliverableImages(product([img(1), img(2, { inFinalSet: true })]))),
    [2]
  ));

console.log("\norderedDeliveryImages - the featured pick leads");
check("an explicit pick is moved to the front, not duplicated", () =>
  assert.deepStrictEqual(
    ids(orderedDeliveryImages(product([
      img(1, { inFinalSet: true }),
      img(2, { inFinalSet: true }),
      img(3, { inFinalSet: true, isFeatured: true }),
    ]))),
    [3, 1, 2]
  ));
check("with no pick, the derived default leads", () => {
  // Research named supplier photo index 1 as clearest; its enhanced version is
  // starred, so that enhanced image is the default and must lead.
  const p = product(
    [
      img(10, { source: "raw_supplier" }),
      img(11, { source: "raw_supplier" }),
      img(20, { source: "gpt_enhanced", derivedFromId: 10, inFinalSet: true }),
      img(21, { source: "gpt_enhanced", derivedFromId: 11, inFinalSet: true }),
    ],
    { research: { bestImageIndex: 1 } as any }
  );
  assert.strictEqual(deriveFeaturedImage(p, deliverableImages(p))?.id, 21);
  assert.deepStrictEqual(ids(orderedDeliveryImages(p)), [21, 20]);
});
check("improving an upload in place does not shift the research index", () => {
  // Research picked supplier photo index 1. Photo 10 was then improved in
  // place, which relabels it AI-edited but keeps its row and its position.
  // Counting only raw_supplier rows would slide index 1 onto photo 12.
  const p = product(
    [
      img(10, { source: "gpt_enhanced", derivedFromId: null }),
      img(11, { source: "raw_supplier" }),
      img(12, { source: "raw_supplier" }),
      img(21, { source: "gpt_enhanced", derivedFromId: 11, inFinalSet: true }),
      img(22, { source: "gpt_enhanced", derivedFromId: 12, inFinalSet: true }),
    ],
    { research: { bestImageIndex: 1 } as any }
  );
  assert.strictEqual(deriveFeaturedImage(p, deliverableImages(p))?.id, 21);
});
check("an improved upload is the deliverable itself, needing no redraw", () => {
  const p = product(
    [
      img(10, { source: "raw_supplier" }),
      img(11, { source: "gpt_enhanced", derivedFromId: null, inFinalSet: true }),
      img(20, { source: "gpt_enhanced", derivedFromId: 10, inFinalSet: true }),
    ],
    { research: { bestImageIndex: 1 } as any }
  );
  assert.strictEqual(deriveFeaturedImage(p, deliverableImages(p))?.id, 11);
  assert.deepStrictEqual(ids(orderedDeliveryImages(p)), [11, 20]);
});
check("the rest keep the order the gallery shows", () =>
  assert.deepStrictEqual(
    ids(orderedDeliveryImages(product([
      img(5, { inFinalSet: true }),
      img(6, { inFinalSet: true }),
      img(7, { inFinalSet: true }),
    ]))),
    [5, 6, 7]
  ));
check("an empty final set delivers nothing", () =>
  assert.deepStrictEqual(ids(orderedDeliveryImages(product([img(1)]))), []));
check("the store's cap is applied after ordering, so the pick survives it", () => {
  const many = Array.from({ length: MAX_DELIVERED_IMAGES + 5 }, (_, i) =>
    img(i + 1, { inFinalSet: true })
  );
  // The last image is the pick - without ordering first it would be one of the
  // five the cap discards.
  many[many.length - 1] = img(999, { inFinalSet: true, isFeatured: true });
  const ordered = orderedDeliveryImages(product(many));
  assert.strictEqual(ordered.length, MAX_DELIVERED_IMAGES);
  assert.strictEqual(ordered[0].id, 999);
});

console.log("\nbannerImage - the custom field, not a gallery entry");
check("the NAS banner is chosen, not the featured pick", () =>
  assert.strictEqual(
    bannerImage(product([
      img(1, { inFinalSet: true, isFeatured: true }),
      img(2, { kind: "nasbanner" }),
    ]))?.id,
    2
  ));
check("it is sent even when it was never starred", () =>
  assert.strictEqual(
    bannerImage(product([img(2, { kind: "nasbanner", inFinalSet: false })]))?.id,
    2
  ));
check("the newest wins when a product has several", () =>
  assert.strictEqual(
    bannerImage(product([
      img(2, { kind: "nasbanner" }),
      img(3, { kind: "nasbanner" }),
    ]))?.id,
    3
  ));
check("no banner means the field is omitted", () =>
  assert.strictEqual(bannerImage(product([img(1, { inFinalSet: true })])), null));

console.log("\nprimaryVideo - the first upload wins");
check("the earliest video is taken", () =>
  assert.strictEqual(
    primaryVideo(product([
      img(1, { inFinalSet: true }),
      img(2, { source: "raw_video", isVideo: true }),
      img(3, { source: "raw_video", isVideo: true }),
    ]))?.id,
    2
  ));
check("no video means the field is omitted", () =>
  assert.strictEqual(primaryVideo(product([img(1)])), null));

console.log("\ndeliveryName - the store lists in Hebrew");
check("Hebrew wins when present", () =>
  assert.strictEqual(deliveryName(product([])), "שואב חלונות"));
check("English is the fallback, not a silent substitute", () =>
  assert.strictEqual(deliveryName(product([], { titleHe: "  " })), "Window Vacuum"));
check("no name at all is empty, which is not deliverable", () =>
  assert.strictEqual(deliveryName(product([], { titleHe: "", title: "" })), ""));

console.log(`\n${passed} checks passed`);
