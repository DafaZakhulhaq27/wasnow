import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../action/comment.ts", import.meta.url));
const MARKER = "<!-- wasnow:abcd1234 -->";
const BOT = "github-actions[bot]";

interface Comment {
  id: number;
  body: string;
  user: { login: string };
}

/** The part of the GitHub API that the script uses. */
async function setUp(t: TestContext, options: { comments?: Comment[]; refs?: string[]; readOnly?: boolean } = {}) {
  const comments = options.comments ?? [];
  const refs = new Map((options.refs ?? []).map((ref) => [ref, "old"]));
  const blobs: string[] = [];
  const commits: { parents: string[] }[] = [];
  const writes: string[] = [];

  const server = createServer(async (request, response) => {
    let input = "";
    for await (const chunk of request) input += chunk;
    const body = input ? JSON.parse(input) : {};
    const url = new URL(request.url!, "http://localhost");
    const route = `${request.method} ${url.pathname.replace("/repos/me/app/", "")}`;
    const answer = (status: number, content: unknown) => response.writeHead(status).end(JSON.stringify(content));

    if (request.headers.authorization !== "Bearer secret") return answer(401, {});
    if (request.method !== "GET") {
      if (options.readOnly) return answer(403, { message: "Resource not accessible by integration" });
      writes.push(route);
    }
    if (route === "GET issues/7/comments") {
      const page = Number(url.searchParams.get("page"));
      return answer(200, comments.slice((page - 1) * 100, page * 100));
    }
    if (route === "POST git/blobs") return answer(201, { sha: `blob${blobs.push(Buffer.from(body.content, body.encoding).toString())}` });
    if (route === "POST git/trees") return answer(201, { sha: "tree" });
    if (route === "POST git/commits") return answer(201, { sha: `commit${commits.push(body)}` });
    if (route === "POST git/refs") {
      if (refs.has(body.ref)) return answer(422, { message: "Reference already exists" });
      refs.set(body.ref, body.sha);
      return answer(201, {});
    }
    if (route === "PATCH git/refs/wasnow/7/abcd1234" && body.force) {
      refs.set("refs/wasnow/7/abcd1234", body.sha);
      return answer(200, {});
    }
    if (route === "POST issues/7/comments") {
      comments.push({ id: 1000, body: body.body, user: { login: BOT } });
      return answer(201, { html_url: "https://github.test/comment" });
    }
    const edited = comments.find((comment) => route === `PATCH issues/comments/${comment.id}`);
    if (!edited) return answer(404, {});
    edited.body = body.body;
    return answer(200, { html_url: "https://github.test/comment" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(join(tmpdir(), "comment-"));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const event = join(dir, "event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, head: { sha: "f00d" } } }));

  const run = (images: Record<string, string>) => {
    const folder = mkdtempSync(join(dir, "images-"));
    for (const [name, content] of Object.entries(images)) writeFileSync(join(folder, name), content);
    const env = {
      ...process.env,
      GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      GITHUB_EVENT_PATH: event,
      GITHUB_REPOSITORY: "me/app",
      GITHUB_SERVER_URL: "https://github.test",
      GITHUB_TOKEN: "secret",
      WASNOW_FOLDER: folder,
      WASNOW_KEY: "abcd1234",
    };
    return new Promise<{ code: number; output: string }>((resolve) =>
      execFile(process.execPath, [SCRIPT], { env }, (error, stdout) => resolve({ code: Number(error?.code ?? 0), output: stdout })),
    );
  };
  return { run, comments, refs, blobs, commits, writes };
}

const other = (id: number, body = "Nice!"): Comment => ({ id, body, user: { login: "someone" } });

test("stores the images outside the branches and comments them", async (t) => {
  const github = await setUp(t);
  const { code, output } = await github.run({ "settings-mobile.png": "two", "home.png": "one", "notes.txt": "no" });
  assert.equal(code, 0, output);
  assert.deepEqual(github.blobs, ["one", "two"]);
  assert.deepEqual(github.commits[0]?.parents, []);
  assert.deepEqual([...github.refs], [["refs/wasnow/7/abcd1234", "commit1"]]);
  assert.equal(github.comments.length, 1);
  assert.ok(github.comments[0]!.body.startsWith(`${MARKER}\n![Before and after: home](https://github.test/me/app/blob/commit1/home.png?raw=true)`));
  assert.match(github.comments[0]!.body, /settings-mobile\.png\?raw=true/);
});

test("the next push updates the same comment", async (t) => {
  const github = await setUp(t);
  await github.run({ "home.png": "one" });
  const { code, output } = await github.run({ "home.png": "two" });
  assert.equal(code, 0, output);
  assert.deepEqual([...github.refs], [["refs/wasnow/7/abcd1234", "commit2"]]);
  assert.equal(github.comments.length, 1);
  assert.match(github.comments[0]!.body, /commit2\/home\.png/);

  await github.run({});
  assert.equal(github.comments[0]!.body, `${MARKER}\nNo visible change in f00d.`);
});

test("no visible change and no comment yet: stays quiet", async (t) => {
  const github = await setUp(t, { comments: [other(1)] });
  const { code } = await github.run({});
  assert.equal(code, 0);
  assert.deepEqual(github.writes, []);
});

test("finds its comment on a later page, and leaves copies by others alone", async (t) => {
  const comments = Array.from({ length: 120 }, (_, i) => other(i, `${MARKER}\nfake`));
  comments[110] = { id: 500, body: `${MARKER}\nold`, user: { login: BOT } };
  const github = await setUp(t, { comments });
  await github.run({ "home.png": "one" });
  assert.equal(github.comments.length, 120);
  assert.match(github.comments[110]!.body, /home\.png/);
  assert.equal(github.comments.filter((comment) => comment.body.endsWith("fake")).length, 119);
});

test("explains which permissions are missing", async (t) => {
  const github = await setUp(t, { readOnly: true });
  const { code, output } = await github.run({ "home.png": "one" });
  assert.equal(code, 1);
  assert.match(output, /^::error::.*"contents: write" and "pull-requests: write"/);
});
