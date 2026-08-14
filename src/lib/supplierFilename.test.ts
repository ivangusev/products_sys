import assert from "assert";
import { parseProductIdFromFilename, resolveProductId } from "./supplierFilename.js";

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
};

const id = (filename: string) => parseProductIdFromFilename(filename);

console.log("parseProductIdFromFilename - names that carry an id");
check("the supplier's usual shape", () => assert.strictEqual(id("95 (3).png"), 95));
check("a bare id", () => assert.strictEqual(id("95.png"), 95));
check("no space before the counter", () => assert.strictEqual(id("95(3).png"), 95));
check("surrounding whitespace", () => assert.strictEqual(id("  95 (3) .png"), 95));
check("any image extension", () => assert.strictEqual(id("1204 (12).webp"), 1204));
check("uppercase extension", () => assert.strictEqual(id("7.JPG"), 7));
check("no extension at all", () => assert.strictEqual(id("95"), 95));

console.log("\nparseProductIdFromFilename - names that do not");
// The whole point of anchoring the pattern: each of these would become a real
// product id under a looser "leading digits" rule, filing images under a
// number nobody chose.
check("a date-prefixed name", () => assert.strictEqual(id("2024-catalog.jpg"), null));
check("an id with a suffix", () => assert.strictEqual(id("95_front.png"), null));
check("a camera name", () => assert.strictEqual(id("IMG_2231.jpg"), null));
check("digits after text", () => assert.strictEqual(id("product95.png"), null));
check("a decimal", () => assert.strictEqual(id("9.5.png"), null));
check("id zero", () => assert.strictEqual(id("0.png"), null));
check("longer than any real id", () => assert.strictEqual(id("1234567890.png"), null));
check("an empty name", () => assert.strictEqual(id(""), null));
check("a dotfile is a name, not an extension", () => assert.strictEqual(id(".95"), null));

console.log("\nresolveProductId - a batch of files");
check("every file agrees", () =>
  assert.deepStrictEqual(resolveProductId(["95.png", "95 (2).png", "95 (3).png"]), {
    status: "ok",
    productId: 95,
    namedFiles: 3,
  }));
check("one named file is enough; the rest ride along", () =>
  assert.deepStrictEqual(resolveProductId(["IMG_2231.jpg", "95 (2).png", "detail.jpg"]), {
    status: "ok",
    productId: 95,
    namedFiles: 1,
  }));
check("no file carries an id", () =>
  assert.deepStrictEqual(resolveProductId(["IMG_2231.jpg", "detail.jpg"]), { status: "none" }));
check("an empty batch", () =>
  assert.deepStrictEqual(resolveProductId([]), { status: "none" }));
check("two products in one batch is refused, not merged", () =>
  assert.deepStrictEqual(resolveProductId(["102.png", "95 (2).png", "95.png"]), {
    status: "conflict",
    ids: [95, 102],
  }));

console.log(`\n${passed} checks passed`);
