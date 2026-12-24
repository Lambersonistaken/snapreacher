// Tests for tiny-utils. Output is deterministic (no timings), so a replay sees the same tool results.
import { slugify } from "./src/slugify.js";
import { parseDuration } from "./src/duration.js";
import { wordCount } from "./src/wordcount.js";

const show = (v) => JSON.stringify(v);
function eq(actual, expected) {
  if (show(actual) !== show(expected)) throw new Error(`expected ${show(expected)}, got ${show(actual)}`);
}
function throws(fn) {
  try {
    fn();
  } catch {
    return;
  }
  throw new Error("expected an error, none was thrown");
}

const cases = [
  ["slugify: punctuation", () => eq(slugify("Hello, World!"), "hello-world")],
  ["slugify: accents and spaces", () => eq(slugify("  Crème Brûlée  "), "creme-brulee")],
  ["slugify: repeated separators", () => eq(slugify("a -- b__c"), "a-b-c")],
  ["parseDuration: one unit", () => eq(parseDuration("45s"), 45)],
  ["parseDuration: several units", () => eq(parseDuration("1h30m"), 5400)],
  ["parseDuration: spaces between units", () => eq(parseDuration("1h 5m 10s"), 3910)],
  ["parseDuration: rejects garbage", () => throws(() => parseDuration("soon"))],
  ["wordCount: case and punctuation", () => eq(wordCount("The cat. the CAT!"), { the: 2, cat: 2 })],
  ["wordCount: extra whitespace", () => eq(wordCount("  a  b\na "), { a: 2, b: 1 })],
];

let failed = 0;
for (const [name, fn] of cases) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
