import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { PNG } from "pngjs";
import { compose, crop } from "./compose.ts";
import { addContext, findChange, type ContextOptions } from "./diff.ts";
import { SCALE, shoot, type ShotOptions } from "./shoot.ts";

export interface CompareOptions extends ShotOptions {
  out: string;
  /** Keep the whole page instead of cropping to the change. */
  full: boolean;
}

export type Result =
  | { kind: "changed"; file: string }
  | { kind: "same" }
  | { kind: "missing"; status: number };

/** "/" becomes "home", "/settings/team?tab=1" becomes "settings-team-tab-1". */
export function fileName(path: string): string {
  return path.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "home";
}

const CONTEXT: ContextOptions = {
  gap: 20 * SCALE,
  reach: { x: 640 * SCALE, y: 320 * SCALE },
  minWidth: 360 * SCALE,
  minHeight: 120 * SCALE,
};

/** An empty page in the background color of `image`. */
function blank(image: PNG): PNG {
  const { width, height } = image;
  const pixel = image.data.subarray(0, 4);
  const empty = new PNG({ width, height });
  empty.data.fill(pixel);
  return empty;
}

const pageUrl = (path: string, base: string) => (path === "/" ? base : new URL(path, base).href);

export async function comparePage(
  browser: Browser,
  path: string,
  beforeBase: string,
  afterBase: string,
  options: CompareOptions,
): Promise<Result> {
  const [before, after] = await Promise.all([
    shoot(browser, pageUrl(path, beforeBase), options),
    shoot(browser, pageUrl(path, afterBase), options),
  ]);
  if (after.status >= 400) return { kind: "missing", status: after.status };

  const afterImage = PNG.sync.read(after.png);
  const { width, height } = options.viewport;
  const caption = `${path} · ${width}×${height}${options.dark ? " · dark" : ""}`;
  let image: Buffer;
  if (before.status >= 400) {
    const empty = blank(afterImage);
    const content = options.full ? null : findChange(empty, afterImage);
    image = await compose(
      browser,
      { image: null, note: `This page did not exist (${before.status}).` },
      { image: content ? crop(afterImage, addContext(empty, afterImage, content, CONTEXT).after) : afterImage },
      caption,
    );
  } else {
    const beforeImage = PNG.sync.read(before.png);
    const found = findChange(beforeImage, afterImage);
    if (!found) return { kind: "same" };
    const change = addContext(beforeImage, afterImage, found, CONTEXT);
    image = await compose(
      browser,
      { image: options.full ? beforeImage : crop(beforeImage, change.before) },
      { image: options.full ? afterImage : crop(afterImage, change.after) },
      caption,
    );
  }

  await mkdir(options.out, { recursive: true });
  const suffix = `${width < 600 ? "-mobile" : ""}${options.dark ? "-dark" : ""}`;
  const file = join(options.out, `${fileName(path)}${suffix}.png`);
  await writeFile(file, image);
  return { kind: "changed", file };
}
