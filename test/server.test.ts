import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileName } from "../src/compare.ts";
import { findLocalUrl, serveFolder, startCommand } from "../src/server.ts";

test("reads the address from dev server output", () => {
  const vite = "\u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5174\u001b[22m/\u001b[39m";
  assert.equal(findLocalUrl(vite), "http://localhost:5174/");
  assert.equal(findLocalUrl("- Local:  http://localhost:3000\n- Network: http://192.168.1.5:3000"), "http://localhost:3000");
  assert.equal(findLocalUrl("listening on http://0.0.0.0:8080"), "http://localhost:8080");
  assert.equal(findLocalUrl("docs: https://vite.dev/config"), null);
});

test("file names are readable and safe", () => {
  assert.equal(fileName("/"), "home");
  assert.equal(fileName("/settings/team?tab=1"), "settings-team-tab-1");
  assert.equal(fileName("/../../etc"), "etc");
});

test("the file server stays inside its folder", async () => {
  const parent = await mkdtemp(join(tmpdir(), "wasnow-test-"));
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(parent, "site"));
  await writeFile(join(parent, "secret.txt"), "secret");
  await writeFile(join(parent, "site", "index.html"), "hello");
  const server = await serveFolder(join(parent, "site"));
  try {
    assert.equal(await (await fetch(server.url)).text(), "hello");
    assert.equal((await fetch(`${server.url}..%2fsecret.txt`)).status, 404);
  } finally {
    await server.stop();
    await rm(parent, { recursive: true });
  }
});

test("starts a server that uses PORT, and stops it", async () => {
  const server = await startCommand(tmpdir(), `node -e "require('http').createServer((q,s)=>s.end('up')).listen(process.env.PORT)"`, 10_000);
  assert.equal(await (await fetch(server.url)).text(), "up");
  await server.stop();
  await assert.rejects(fetch(server.url));
});

test("a server that crashes reports its own output", async () => {
  await assert.rejects(startCommand(tmpdir(), `node -e "console.error('missing DATABASE_URL');process.exit(1)"`, 10_000), /missing DATABASE_URL/);
});
