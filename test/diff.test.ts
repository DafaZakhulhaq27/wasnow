import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { addContext, findChange } from "../src/diff.ts";

const COLORS: Record<string, number> = { ".": 0, a: 60, b: 120, c: 180, z: 240 };

/** Each character is one pixel. */
function image(...rows: string[]): PNG {
  const png = new PNG({ width: rows[0]!.length, height: rows.length });
  rows.join("").split("").forEach((char, i) => {
    png.data.set([COLORS[char]!, 0, 0, 255], i * 4);
  });
  return png;
}

test("identical images have no change", () => {
  assert.equal(findChange(image("....", ".aa."), image("....", ".aa.")), null);
});

test("finds the box around a changed pixel", () => {
  const change = findChange(image("....", "....", "...."), image("....", "..z.", "...."));
  assert.deepEqual(change?.after, { x: 2, y: 1, width: 1, height: 1 });
  assert.deepEqual(change?.before, change?.after);
});

test("an inserted row does not mark what it pushed down", () => {
  const change = findChange(image("aaaa", "bbbb", "cccc"), image("aaaa", ".zz.", "bbbb", "cccc"));
  assert.deepEqual(change?.after, { x: 1, y: 1, width: 2, height: 1 });
  assert.equal(change?.before.height, 0);
});

test("a removed row is shown on the before side", () => {
  const change = findChange(image("aaaa", ".zz.", "bbbb"), image("aaaa", "bbbb"));
  assert.deepEqual(change?.before, { x: 1, y: 1, width: 2, height: 1 });
  assert.equal(change?.after.height, 0);
});

const context = { gap: 2, reach: { x: 9, y: 9 }, minWidth: 0, minHeight: 0 };

test("context grows to the empty space around a card", () => {
  const card = (inside: string) => [
    "..............",
    "..............",
    "...aaaaaaa....",
    `...a.${inside}.a....`,
    "...aaaaaaa....",
    "..............",
    "..............",
  ];
  const [before, after] = [image(...card("bbb")), image(...card("bbz"))];
  const change = findChange(before, after)!;
  assert.deepEqual(change.after, { x: 7, y: 3, width: 1, height: 1 });
  assert.deepEqual(addContext(before, after, change, context).after, { x: 1, y: 0, width: 11, height: 7 });
});

test("a card with uneven padding is shown whole", () => {
  const card = (text: string) => [
    "................",
    "................",
    "..aaaaaaaaaaaa..",
    "..a..........a..",
    `..a..${text}..a..`,
    "..a..........a..",
    "..a..........a..",
    "..aaaaaaaaaaaa..",
    "................",
    "................",
  ];
  const [before, after] = [image(...card("bcbcbc")), image(...card("zczczc"))];
  assert.deepEqual(addContext(before, after, findChange(before, after)!, context).after, { x: 0, y: 0, width: 16, height: 10 });
});

test("context keeps both sides aligned when a row was inserted or removed", () => {
  const short = image("aaaa", "....", "....", "bbbb", "....", "....", "cccc");
  const long = image("aaaa", "....", "....", "zzz.", "bbbb", "....", "....", "cccc");
  const wide = { ...context, minWidth: 4 };
  const inserted = addContext(short, long, findChange(short, long)!, wide);
  assert.deepEqual(inserted.after, { x: 0, y: 1, width: 4, height: 6 });
  assert.deepEqual(inserted.before, { x: 0, y: 1, width: 4, height: 5 });
  const removed = addContext(long, short, findChange(long, short)!, wide);
  assert.deepEqual([removed.before, removed.after], [inserted.after, inserted.before]);
});

test("context has a minimum size and stays inside the image", () => {
  const before = image("......", "......", "......", "......");
  const after = image("z.....", "......", "......", "......");
  const change = findChange(before, after)!;
  const small = addContext(before, after, change, { ...context, gap: 1, minWidth: 4, minHeight: 3 });
  assert.deepEqual(small.after, { x: 0, y: 0, width: 4, height: 3 });
  const huge = addContext(before, after, change, { ...context, minWidth: 99, minHeight: 99 });
  assert.deepEqual(huge.after, { x: 0, y: 0, width: 6, height: 4 });
});

test("tiny color noise is not a change", () => {
  const before = image("....");
  const after = image("....");
  after.data[0]! += 3;
  assert.equal(findChange(before, after), null);
});
