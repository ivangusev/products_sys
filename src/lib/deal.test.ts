import assert from "assert";
import {
  DEAL_NOTE,
  dealName,
  hasDealSuffix,
  stripDealNote,
  stripDealSuffix,
  withDealSuffix,
} from "./deal.js";

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
};

const VENUS = "סכין גילוח לנשים Gillette Venus ComfortGlide White Tea עם 2 ראשים";
const VECTOR = "סכין גילוח ידני Gillette Vector 3 עם 4 ראשי 3 להבים";

/** The whole tail: the digits, then the words that say what they mean. */
const deal = (name: string) => `${name} 1+1 ${DEAL_NOTE}`;

console.log("withDealSuffix - the offer goes on the end of the name");
check("a Hebrew name keeps every word of itself", () =>
  assert.strictEqual(withDealSuffix(VENUS), deal(VENUS)));
check("a name ending in a count is not confused for one", () =>
  assert.strictEqual(withDealSuffix(VECTOR), deal(VECTOR)));
check("applying it twice leaves one offer, not two", () =>
  assert.strictEqual(withDealSuffix(withDealSuffix(VENUS)), deal(VENUS)));
check("a name carrying only the digits gains the words", () =>
  assert.strictEqual(withDealSuffix(`${VECTOR} 1 + 1`), deal(VECTOR)));
check("an unnamed product stays unnamed", () =>
  assert.strictEqual(withDealSuffix("   "), ""));

console.log("\nstripDealSuffix - and comes back off");
check("the whole tail is removed", () =>
  assert.strictEqual(stripDealSuffix(deal(VENUS)), VENUS));
check("a tail written before the words existed is removed too", () =>
  assert.strictEqual(stripDealSuffix(`${VENUS} 1+1`), VENUS));
check("loose spacing is removed too", () =>
  assert.strictEqual(stripDealSuffix(`${VENUS} 1 + 1`), VENUS));
check("a name without the offer is untouched", () =>
  assert.strictEqual(stripDealSuffix(VENUS), VENUS));
check("a count inside the name survives", () =>
  assert.strictEqual(stripDealSuffix("מארז 1+1 סוללות AA"), "מארז 1+1 סוללות AA"));

console.log("\nstripDealNote - what the image prompts quote");
check("the words go, the digits stay", () =>
  assert.strictEqual(stripDealNote(deal(VENUS)), `${VENUS} 1+1`));
check("a name with no words is left alone", () =>
  assert.strictEqual(stripDealNote(`${VENUS} 1+1`), `${VENUS} 1+1`));
check("an ordinary name is left alone", () =>
  assert.strictEqual(stripDealNote(VENUS), VENUS));

console.log("\nhasDealSuffix");
check("recognises the whole tail", () => assert.ok(hasDealSuffix(deal(VECTOR))));
check("recognises the digits alone", () => assert.ok(hasDealSuffix(`${VECTOR} 1+1`)));
check("recognises them loosely spaced", () => assert.ok(hasDealSuffix(`${VECTOR} 1 +1`)));
check("an ordinary name has none", () => assert.ok(!hasDealSuffix(VECTOR)));

console.log("\ndealName - the name a product should carry");
check("on adds the offer", () =>
  assert.strictEqual(dealName(VENUS, true), deal(VENUS)));
check("off removes it again", () =>
  assert.strictEqual(dealName(deal(VENUS), false), VENUS));
check("off cleans up a name from before the words existed", () =>
  assert.strictEqual(dealName(`${VENUS} 1+1`, false), VENUS));
check("off on an ordinary name changes nothing", () =>
  assert.strictEqual(dealName(VENUS, false), VENUS));

console.log(`\n${passed} checks passed`);
