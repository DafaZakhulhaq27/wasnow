import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import type { Browser } from "playwright-core";
import { PNG } from "pngjs";
import { compose, crop } from "./compose.ts";
import { addContext, findChange, type ContextOptions } from "./diff.ts";
import { UserError } from "./errors.ts";
import { SCALE, shoot, type ShotOptions } from "./shoot.ts";

export interface OutputOptions {
  out: string;
  /** Keep the whole page instead of cropping to the change. */
  full: boolean;
}

export type CompareOptions = ShotOptions & OutputOptions;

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

/** Both images side by side, cropped to what changed. Null when they look the same. */
async function composeChange(browser: Browser, before: PNG, after: PNG, full: boolean, caption: string): Promise<Buffer | null> {
  const found = findChange(before, after);
  if (!found) return null;
  const change = addContext(before, after, found, CONTEXT);
  return compose(
    browser,
    { image: full ? before : crop(before, change.before) },
    { image: full ? after : crop(after, change.after) },
    caption,
  );
}

async function save(image: Buffer, out: string, name: string): Promise<Result> {
  await mkdir(out, { recursive: true });
  const file = join(out, name);
  await writeFile(file, image);
  return { kind: "changed", file };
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
  let image: Buffer | null;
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
    image = await composeChange(browser, PNG.sync.read(before.png), afterImage, options.full, caption);
    if (!image) return { kind: "same" };
  }

  const suffix = `${width < 600 ? "-mobile" : ""}${options.dark ? "-dark" : ""}`;
  return save(image, options.out, `${fileName(path)}${suffix}.png`);
}

async function readImage(file: string): Promise<PNG> {
  const content = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    throw new UserError(`Could not read ${file}${error.code === "ENOENT" ? ": there is no such file" : `: ${error.message}`}`);
  });
  try {
    return PNG.sync.read(content);
  } catch {
    throw new UserError(`${file} is not a PNG image`);
  }
}

/** Compare two screenshots that were taken with another tool, such as adb or simctl. */
export async function compareImages(browser: Browser, beforeFile: string, afterFile: string, options: OutputOptions): Promise<Result> {
  const name = `${fileName(basename(afterFile, extname(afterFile)))}.png`;
  const target = resolve(options.out, name);
  // Not case sensitive, because the file system of a Mac is not either.
  const overwritten = [beforeFile, afterFile].find((file) => resolve(file).toLowerCase() === target.toLowerCase());
  if (overwritten) throw new UserError(`The result would overwrite ${overwritten}. Pick another folder with --out.`);

  const [before, after] = await Promise.all([readImage(beforeFile), readImage(afterFile)]);
  if (before.width !== after.width) {
    throw new UserError(`The screenshots are ${before.width} and ${after.width} pixels wide. Take both on the same device.`);
  }
  const image = await composeChange(browser, before, after, options.full, `${after.width}×${after.height}`);
  return image ? save(image, options.out, name) : { kind: "same" };
}
