import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { serveFolder } from "../src/server.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

const page = (body: string) =>
  `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px sans-serif;height:1500px}div{padding:20px}</style>${body}`;

/** A git repository with one commit, and a separate temp folder to check for leftovers. */
function setUp(t: TestContext, files: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "e2e-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo");
  const temp = join(dir, "temp");
  mkdirSync(repo);
  mkdirSync(temp);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
  const write = (name: string, content: string) => {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), content);
  };
  git("init", "-q", "-b", "main");
  for (const [name, content] of Object.entries(files)) write(name, content);
  git("add", "-A");
  git("commit", "-qm", "base");

  const startIn = (folder: string, ...args: string[]) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: join(repo, folder), env: { ...process.env, TMPDIR: temp, NO_COLOR: "1" } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const done = new Promise<{ code: number | null; output: string }>((resolve) =>
      child.on("close", (code) => resolve({ code, output })),
    );
    return { child, done, output: () => output };
  };
  const start = (...args: string[]) => startIn(".", ...args);
  const assertNoLeftovers = () => {
    assert.equal(git("worktree", "list").trim().split("\n").length, 1, "worktree left behind");
    assert.deepEqual(readdirSync(temp).filter((name) => name.startsWith("wasnow-")), []);
  };
  const image = (name: string) => PNG.sync.read(readFileSync(join(repo, ".wasnow", name)));
  return { repo, git, write, start, startIn, assertNoLeftovers, image };
}

describe("wasnow", { concurrency: 4 }, () => {
  test("changed, unchanged and new pages", async (t) => {
    const s = setUp(t, {
      "index.html": page("<div>Hello</div><div id=x>Old</div><div>Footer</div>"),
      "same.html": page("<div>Same</div>"),
    });
    s.git("switch", "-qc", "feature");
    s.write("index.html", page("<div>Hello</div><div>Inserted</div><div id=x>New</div><div>Footer</div>"));
    s.write("new.html", page("<div>Brand new</div>"));
    s.git("add", "-A");
    s.git("commit", "-qm", "change");

    const { code, output } = await s.start("/", "/same.html", "/new.html", "/none.html").done;
    assert.match(output, /\/ {2}\.wasnow\/home\.png/);
    assert.match(output, /\/same\.html {2}no visible change/);
    assert.match(output, /\/new\.html {2}\.wasnow\/new-html\.png/);
    assert.match(output, /\/none\.html {2}the new version answered 404/);
    assert.equal(code, 1);
    // Cropped: the page is 1500px tall, the change is near the top.
    assert.ok(s.image("home.png").height < 700 * 2, "image was not cropped");
    assert.equal(s.git("status", "--porcelain"), "", "the output folder shows up in git");
    s.assertNoLeftovers();
  });

  const details = (text: string) => page(`<details><summary>More</summary><div>${text}</div></details>`);
  for (const [name, args, expected, exitCode] of [
    ["a change in a closed menu is not visible", [], /no visible change/, 0],
    ["--click opens the menu first", ["--click", "text=More"], /home\.png/, 0],
    ["--click explains what it could not find", ["--click", "#nope"], /Could not click "#nope"/, 1],
  ] as const) {
    test(name, async (t) => {
      const s = setUp(t, { "index.html": details("one") });
      s.write("index.html", details("two"));
      const { code, output } = await s.start("/", ...args).done;
      assert.match(output, expected);
      assert.equal(code, exitCode);
      s.assertNoLeftovers();
    });
  }

  test("runs from a package inside a monorepo", async (t) => {
    const s = setUp(t, { ".gitignore": "node_modules\n", "apps/web/index.html": page("<div>Old</div>"), "index.html": page("root") });
    s.write("apps/web/index.html", page("<div>New</div>"));
    const { output } = await s.startIn("apps/web", "--out", "shots", "--viewport", "800x600").done;
    assert.match(output, /shots\/home\.png/);
    assert.ok(existsSync(join(s.repo, "apps/web/shots/home.png")));
    s.assertNoLeftovers();
  });

  test("compares two running sites without git", async (t) => {
    const s = setUp(t, { "a/index.html": page("<div>One</div>"), "b/index.html": page("<div>Two</div>") });
    rmSync(join(s.repo, ".git"), { recursive: true });
    const sites = await Promise.all([serveFolder(join(s.repo, "a")), serveFolder(join(s.repo, "b"))]);
    t.after(() => Promise.all(sites.map((site) => site.stop())));
    const { code, output } = await s.start("--before-url", sites[0].url, "--after-url", sites[1].url, "--full").done;
    assert.match(output, /home\.png/);
    assert.equal(code, 0);
    assert.ok(s.image("home.png").height > 1500 * 2, "--full was cropped");
  });

  /** A phone screenshot: a header, a button in the given color, and empty space below. */
  const screenshot = (button: number, width = 1080, height = 2400) => {
    const png = new PNG({ width, height });
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const inButton = y >= 600 && y < 720 && x >= 200 && x < 800;
        png.data.fill(y < 100 ? 40 : inButton ? button : 250, (y * width + x) * 4, (y * width + x) * 4 + 3);
        png.data[(y * width + x) * 4 + 3] = 255;
      }
    }
    return PNG.sync.write(png);
  };
  const addImages = (s: ReturnType<typeof setUp>, images: Record<string, Buffer | string>) => {
    for (const [name, content] of Object.entries(images)) writeFileSync(join(s.repo, name), content);
  };

  test("compares two screenshots without git or an app", async (t) => {
    const s = setUp(t, { "README.md": "a phone app" });
    rmSync(join(s.repo, ".git"), { recursive: true });
    addImages(s, { "old.png": screenshot(100), "Login screen.png": screenshot(180), "copy.png": screenshot(100) });

    const { code, output } = await s.start("--before-image", "old.png", "--after-image", "Login screen.png").done;
    assert.match(output, /Login screen\.png {2}\.wasnow\/login-screen\.png/);
    assert.equal(code, 0);
    assert.ok(s.image("login-screen.png").height < 1200, "image was not cropped");

    const same = await s.start("--before-image", "old.png", "--after-image", "copy.png").done;
    assert.match(same.output, /copy\.png {2}no visible change/);
    assert.equal(same.code, 0);
    assert.ok(!existsSync(join(s.repo, ".wasnow/copy.png")));
  });

  for (const [name, args, expected] of [
    ["one screenshot is not enough", ["--after-image", "a.png"], /needed together/],
    ["a page cannot be combined with screenshots", ["/settings", "--before-image", "a.png", "--after-image", "b.png"], /\/settings does not work with/],
    ["--mobile cannot be combined with screenshots", ["--mobile", "--before-image", "a.png", "--after-image", "b.png"], /--mobile does not work with/],
    ["screenshots of different devices", ["--before-image", "a.png", "--after-image", "wide.png"], /1080 and 1179 pixels wide/],
    ["a missing screenshot", ["--before-image", "a.png", "--after-image", "nope.png"], /nope\.png: there is no such file/],
    ["a screenshot that is not a PNG", ["--before-image", "a.png", "--after-image", "text.png"], /text\.png is not a PNG/],
    ["a result on top of a screenshot", ["--before-image", "a.png", "--after-image", "b.png", "--out", "."], /would overwrite b\.png/],
  ] as const) {
    test(`explains ${name}`, async (t) => {
      const s = setUp(t, { "README.md": "a phone app" });
      const b = screenshot(180);
      addImages(s, { "a.png": screenshot(100), "b.png": b, "wide.png": screenshot(180, 1179), "text.png": "not an image" });
      const { code, output } = await s.start(...args).done;
      assert.match(output, expected);
      assert.doesNotMatch(output, /at .*\.ts:\d+/, "stack trace shown to the user");
      assert.equal(code, 1);
      assert.ok(readFileSync(join(s.repo, "b.png")).equals(b), "the screenshot was overwritten");
    });
  }

  test("the old version gets installed packages and .env files", async (t) => {
    const app = (label: string) => `
      const text = require("dep") + process.env.LABEL + ${JSON.stringify(label)};
      require("http").createServer((_, res) => res.setHeader("content-type", "text/html").end("<h1>" + text + "</h1>")).listen(process.env.PORT);`;
    const s = setUp(t, {
      ".gitignore": "node_modules\n.env.local\n",
      "package.json": JSON.stringify({ scripts: { dev: "node --env-file=.env.local app.js" } }),
      "app.js": app("old"),
    });
    s.write("node_modules/dep/index.js", `module.exports = "dep ";`);
    s.write(".env.local", "LABEL=label\n");
    s.write("app.js", app("new"));
    const { code, output } = await s.start().done;
    assert.match(output, /home\.png/);
    assert.equal(code, 0);
    s.assertNoLeftovers();
  });

  test("a dev server that fails is explained and cleaned up", async (t) => {
    const s = setUp(t, { "index.html": page("a") });
    s.write("index.html", page("b"));
    const { code, output } = await s.start("--cmd", `node -e "console.error('no database');process.exit(3)"`).done;
    assert.equal(code, 1);
    assert.match(output, /stopped before the app was ready:\nno database/);
    assert.doesNotMatch(output, /at .*\.ts:\d+/, "stack trace shown to the user");
    s.assertNoLeftovers();
  });

  for (const [when, args, ready] of [
    ["while the app starts", ["--cmd", `node -e "require('fs').writeFileSync('pid',String(process.pid));setInterval(()=>{},1e3)"`], "pid"],
    ["while taking screenshots", ["--wait", "#never"], null],
  ] as const) {
    test(`Ctrl+C ${when} cleans up`, async (t) => {
      const s = setUp(t, { "index.html": page("a") });
      s.write("index.html", page("b"));
      const run = s.start(...args);
      while (ready ? !existsSync(join(s.repo, ready)) : !run.output().includes("Started")) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, ready ? 200 : 1500));
      run.child.kill("SIGINT");
      const { code, output } = await run.done;
      assert.equal(code, 130);
      assert.doesNotMatch(output, /✗/);
      if (ready) assert.throws(() => process.kill(Number(readFileSync(join(s.repo, ready), "utf8")), 0), "dev server still running");
      s.assertNoLeftovers();
    });
  }

  test("nothing to compare", async (t) => {
    const s = setUp(t, { "index.html": page("a") });
    const { code, output } = await s.start().done;
    assert.equal(code, 1);
    assert.match(output, /Nothing to compare/);
    assert.ok(!existsSync(join(s.repo, ".wasnow")));
  });
});
