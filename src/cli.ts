#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseArgs, styleText } from "node:util";
import { compareImages, comparePage, type Result } from "./compare.ts";
import { UserError } from "./errors.ts";
import { checkoutBase, packageManager, repoRoot, resolveBase } from "./git.ts";
import { detectCommand, serveFolder, startCommand, type Server } from "./server.ts";
import { launchBrowser } from "./shoot.ts";

const HELP = `wasnow: a before/after image of your UI change, for the pull request

Usage
  wasnow [paths...] [options]

Examples
  wasnow                          compare the home page with the main branch
  wasnow /settings /billing       compare two pages
  wasnow / --click "text=Log in"  open something first
  wasnow --mobile --dark

Options
  --base <ref>         what to compare with (default: where your branch left main)
  --cmd <command>      how to start the app; {port} becomes a free port
  --before-url <url>   use a running site as "before", e.g. production
  --after-url <url>    use a running site as "after", e.g. your open dev server
  --before-image <png> use two screenshots you already have, e.g. of a phone app.
  --after-image <png>  Both are needed, and only --full and --out work with them
  --click <selector>   click this before the screenshot (repeatable)
  --wait <selector>    wait until this is visible
  --mobile             390×844 instead of 1280×800
  --viewport <WxH>     any other size
  --dark               ask for the dark theme
  --full               keep the whole page instead of cropping to the change
  --out <folder>       where to save (default: .wasnow)
  --timeout <seconds>  how long the app may take to start (default: 120)
`;

const interrupted = new AbortController();
const cleanups: (() => Promise<unknown>)[] = [];
let cleaning: Promise<void> | undefined;
/** Stop servers first, then remove the folders they run in. */
function cleanUp(): Promise<void> {
  cleaning ??= (async () => {
    for (const task of cleanups.reverse()) await task().catch(() => {});
  })();
  return cleaning;
}

function parseViewport(value: string): { width: number; height: number } {
  const match = value.match(/^(\d{2,4})x(\d{2,4})$/i);
  if (!match) throw new UserError(`--viewport needs a size like 1024x768, got "${value}"`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function parseSite(flag: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!/^https?:\/\//.test(value) || !URL.canParse(value)) throw new UserError(`${flag} needs a full address like http://localhost:3000`);
  return value;
}

function parseOptions() {
  try {
    return parseArgs({
      allowPositionals: true,
      tokens: true,
      options: {
        base: { type: "string" },
        cmd: { type: "string" },
        "before-url": { type: "string" },
        "after-url": { type: "string" },
        "before-image": { type: "string" },
        "after-image": { type: "string" },
        click: { type: "string", multiple: true, default: [] },
        wait: { type: "string" },
        mobile: { type: "boolean", default: false },
        viewport: { type: "string" },
        dark: { type: "boolean", default: false },
        full: { type: "boolean", default: false },
        out: { type: "string" },
        timeout: { type: "string", default: "120" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    throw new UserError(`${(error as Error).message}\nRun wasnow --help to see every option.`);
  }
}

const WORKS_WITH_IMAGES = ["before-image", "after-image", "full", "out"];

/** The screenshots passed by the user, or null to take them from the app. */
function parseImages({ values, tokens }: ReturnType<typeof parseOptions>): { before: string; after: string } | null {
  const before = values["before-image"];
  const after = values["after-image"];
  if (before === undefined && after === undefined) return null;
  if (!before || !after) throw new UserError("--before-image and --after-image are needed together");
  for (const token of tokens) {
    const ignored =
      token.kind === "positional" ? token.value : token.kind === "option" && !WORKS_WITH_IMAGES.includes(token.name) ? token.rawName : null;
    if (ignored) throw new UserError(`${ignored} does not work with --before-image and --after-image`);
  }
  return { before, after };
}

async function main(): Promise<void> {
  const parsed = parseOptions();
  const { values, positionals } = parsed;
  if (values.help) return void console.log(HELP);
  const images = parseImages(parsed);

  const cwd = process.cwd();
  const paths = positionals.length ? positionals.map((path) => (path.startsWith("/") ? path : `/${path}`)) : ["/"];
  const viewport = values.viewport ? parseViewport(values.viewport) : values.mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const timeout = Number(values.timeout) * 1000;
  if (!(timeout > 0)) throw new UserError("--timeout needs a number of seconds");
  let beforeUrl = parseSite("--before-url", values["before-url"]);
  let afterUrl = parseSite("--after-url", values["after-url"]);

  const step = async <T>(label: string, work: Promise<T>): Promise<T> => {
    const started = Date.now();
    const result = await work;
    console.log(`${styleText("green", "✓")} ${label} ${styleText("dim", `${((Date.now() - started) / 1000).toFixed(1)}s`)}`);
    return result;
  };
  // Registered before it is ready, so Ctrl+C in the middle still cleans up.
  const track = async (server: Promise<Server>) => {
    cleanups.push(async () => (await server).stop());
    return (await server).url;
  };

  if (!images && (!beforeUrl || !afterUrl)) {
    const root = await repoRoot(cwd);
    const command = values.cmd ?? (await detectCommand(cwd, await packageManager(cwd, root)));
    const start = (dir: string) => track(command === null ? serveFolder(dir) : startCommand(dir, command, timeout, interrupted.signal));

    let beforeDir: string | undefined;
    if (!beforeUrl) {
      const base = await resolveBase(cwd, values.base);
      const checkout = checkoutBase(cwd, root, base.commit);
      cleanups.push(async () => (await checkout).remove());
      beforeDir = (await step(`Got the old version (${base.name}, ${base.commit.slice(0, 7)})`, checkout)).cwd;
    }
    const [before, after] = await step(
      `Started ${command ?? "a file server"}`,
      // Wait for both even when one fails, so the other one is stopped too.
      Promise.allSettled([beforeUrl ?? start(beforeDir!), afterUrl ?? start(cwd)]).then((results) =>
        results.map((result) => {
          if (result.status === "rejected") throw result.reason;
          return result.value;
        }),
      ),
    );
    beforeUrl = before!;
    afterUrl = after!;
  }

  const browser = await launchBrowser();
  cleanups.push(() => browser.close());

  const out = resolve(values.out ?? ".wasnow");
  if (!values.out) {
    // The default folder ignores itself, so it never ends up in a commit.
    await mkdir(out, { recursive: true });
    await writeFile(join(out, ".gitignore"), "*\n");
  }

  let changed = 0;
  const report = (name: string, result: Result) => {
    if (result.kind === "changed") {
      changed++;
      console.log(`${name}  ${styleText("bold", relative(cwd, result.file) || result.file)}`);
    } else if (result.kind === "same") {
      console.log(`${name}  ${styleText("dim", "no visible change")}`);
    } else {
      process.exitCode = 1;
      console.log(`${name}  ${styleText("yellow", `the new version answered ${result.status}, so there is nothing to show`)}`);
    }
  };

  if (images) {
    report(images.after, await compareImages(browser, images.before, images.after, { out, full: values.full }));
  } else {
    const now = Date.now();
    console.log();
    for (const path of paths) {
      const result = await comparePage(browser, path, beforeUrl!, afterUrl!, {
        viewport, now, out, dark: values.dark, full: values.full, click: values.click, wait: values.wait,
      });
      report(path, result);
    }
  }
  if (changed) console.log(`\nDrag the ${changed === 1 ? "image" : "images"} into your pull request.`);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    interrupted.abort();
    void cleanUp().then(() => process.exit(130));
  });
}

main()
  .catch((error: unknown) => {
    if (interrupted.signal.aborted) return;
    process.exitCode = 1;
    console.error(`${styleText("red", "✗")} ${error instanceof UserError ? error.message : ((error as Error).stack ?? error)}`);
  })
  .finally(cleanUp);
