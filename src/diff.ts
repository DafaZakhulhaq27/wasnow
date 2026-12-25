import type { PNG } from "pngjs";

/** Region of an image, in image pixels. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the two images differ. Both regions start at the same point and are equally wide. */
export interface Change {
  before: Region;
  after: Region;
}

interface Range {
  start: number;
  end: number;
}

/** Per-channel difference that still counts as the same color. */
const TOLERANCE = 12;

function sameColor(a: PNG, ai: number, b: PNG, bi: number): boolean {
  for (let c = 0; c < 4; c++) {
    if (Math.abs(a.data[ai + c]! - b.data[bi + c]!) > TOLERANCE) return false;
  }
  return true;
}

const offset = (image: PNG, x: number, y: number) => (y * image.width + x) * 4;

function sameRow(a: PNG, ay: number, b: PNG, by: number): boolean {
  for (let x = 0; x < a.width; x++) {
    if (!sameColor(a, offset(a, x, ay), b, offset(b, x, by))) return false;
  }
  return true;
}

/** Every pixel in the area has the color found at `reference`. */
function isFlat(image: PNG, xs: Range, ys: Range, source = image, reference = offset(image, xs.start, ys.start)): boolean {
  for (let y = ys.start; y < ys.end; y++) {
    for (let x = xs.start; x < xs.end; x++) {
      if (!sameColor(source, reference, image, offset(image, x, y))) return false;
    }
  }
  return true;
}

const column = (x: number): Range => ({ start: x, end: x + 1 });

/**
 * Find what changed between two screenshots of the same width.
 *
 * Rows are matched from the top and from the bottom, so content that was only
 * pushed down by an inserted element does not count as changed.
 */
export function findChange(before: PNG, after: PNG): Change | null {
  const shortest = Math.min(before.height, after.height);
  let top = 0;
  while (top < shortest && sameRow(before, top, after, top)) top++;
  if (top === before.height && top === after.height) return null;

  let bottom = 0;
  while (
    bottom < shortest - top &&
    sameRow(before, before.height - 1 - bottom, after, after.height - 1 - bottom)
  ) {
    bottom++;
  }
  const beforeRows: Range = { start: top, end: before.height - bottom };
  const afterRows: Range = { start: top, end: after.height - bottom };

  // Columns can be compared pixel by pixel when the heights match. When they do
  // not, a column is unchanged if it only has the background color of the edge.
  const unchanged = (x: number, edge: number): boolean => {
    if (beforeRows.end === afterRows.end) {
      for (let y = top; y < afterRows.end; y++) {
        if (!sameColor(before, offset(before, x, y), after, offset(after, x, y))) return false;
      }
      return true;
    }
    const source = beforeRows.end > top ? before : after;
    const background = offset(source, edge, top);
    return (
      isFlat(before, column(x), beforeRows, source, background) &&
      isFlat(after, column(x), afterRows, source, background)
    );
  };
  let left = 0;
  let right = after.width;
  while (left < right && unchanged(left, 0)) left++;
  while (right > left && unchanged(right - 1, after.width - 1)) right--;
  if (left === right) [left, right] = [0, after.width];

  const region = (rows: Range): Region => ({ x: left, y: top, width: right - left, height: rows.end - top });
  return { before: region(beforeRows), after: region(afterRows) };
}

export interface ContextOptions {
  /** Width of an empty strip that counts as a place to cut. */
  gap: number;
  /** How far to look for such a strip before cutting anyway. */
  reach: { x: number; y: number };
  minWidth: number;
  minHeight: number;
}

/**
 * Walk away from `from` until `gap` lines in a row are empty and have one color.
 * Falls back to a cut right after `gap` lines when there is none within `reach`.
 */
function findCut(from: number, step: 1 | -1, size: number, gap: number, reach: number, colorOf: (line: number) => number[] | null): number {
  let run = 0;
  let previous: number[] | null = null;
  let line = step < 0 ? from - 1 : from;
  for (; line >= 0 && line < size && Math.abs(line - from) <= reach; line += step) {
    const color = colorOf(line);
    const continues = color && previous && color.every((value, i) => Math.abs(value - previous![i]!) <= TOLERANCE);
    run = continues ? run + 1 : color ? 1 : 0;
    previous = color;
    if (run >= gap) return step < 0 ? line : line + 1;
  }
  if (line < 0) return 0;
  if (line >= size) return size;
  return Math.min(size, Math.max(0, from + step * gap));
}

/** Widen a range to at least `min`, evenly, without leaving 0..size. */
function atLeast({ start, end }: Range, min: number, size: number): Range {
  min = Math.min(min, size);
  if (end - start >= min) return { start, end };
  start = Math.min(Math.max(0, start - Math.floor((min - (end - start)) / 2)), size - min);
  return { start, end: start + min };
}

/**
 * Grow a change until it can be understood on its own. Cuts are made through
 * empty space, so that a card or a line of text is shown whole.
 */
export function addContext(before: PNG, after: PNG, change: Change, options: ContextOptions): Change {
  const { gap, reach, minWidth, minHeight } = options;
  const pixel = (image: PNG, x: number, y: number) => [...image.data.subarray(offset(image, x, y), offset(image, x, y) + 4)];
  const extra = change.after.height - change.before.height;
  let xs: Range = { start: change.after.x, end: change.after.x + change.after.width };
  // Rows of the "after" image. Outside the change, "before" has the same rows.
  let ys: Range = { start: change.after.y, end: change.after.y + change.after.height };

  const columnColor = (x: number): number[] | null => {
    const inBefore: Range = { start: ys.start, end: ys.end - extra };
    if (!isFlat(before, column(x), inBefore) || !isFlat(after, column(x), ys)) return null;
    return ys.end > ys.start ? pixel(after, x, ys.start) : pixel(before, x, ys.start);
  };
  const rowColor = (y: number) => (isFlat(after, xs, { start: y, end: y + 1 }) ? pixel(after, xs.start, y) : null);

  // Wider columns can bring in taller content, such as the card around a line of
  // text, and the other way around. Repeat until both fit; this settles quickly.
  for (let round = 0; round < 5; round++) {
    const previous = [xs.start, xs.end, ys.start, ys.end].join();
    xs = {
      start: findCut(change.after.x, -1, after.width, gap, reach.x, columnColor),
      end: findCut(change.after.x + change.after.width, 1, after.width, gap, reach.x, columnColor),
    };
    ys = {
      start: findCut(change.after.y, -1, after.height, gap, reach.y, rowColor),
      end: findCut(change.after.y + change.after.height, 1, after.height, gap, reach.y, rowColor),
    };
    if ([xs.start, xs.end, ys.start, ys.end].join() === previous) break;
  }

  xs = atLeast(xs, minWidth, after.width);
  const shorter = extra > 0 ? { start: ys.start, end: ys.end - extra } : ys;
  const height = Math.min(before.height, after.height);
  const wanted = atLeast(shorter, minHeight, height);
  const region = (end: number): Region => ({ x: xs.start, y: wanted.start, width: xs.end - xs.start, height: end - wanted.start });
  const afterEnd = extra > 0 ? wanted.end + extra : wanted.end;
  return { before: region(afterEnd - extra), after: region(afterEnd) };
}
