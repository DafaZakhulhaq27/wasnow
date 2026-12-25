import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { UserError } from "./errors.ts";

export interface Server {
  url: string;
  stop(): Promise<void>;
}

const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:\/[^\s"')]*)?/;

/** First local address in a dev server's output, or null. */
export function findLocalUrl(output: string): string | null {
  const match = stripVTControlCharacters(output).match(LOCAL_URL);
  return match ? match[0].replace(/0\.0\.0\.0|\[::\]/, "localhost") : null;
}

/** The command that starts this project, or null for a plain folder of HTML files. */
export async function detectCommand(cwd: string, manager: string): Promise<string | null> {
  const manifest = await readFile(join(cwd, "package.json"), "utf8").catch(() => null);
  const scripts = manifest ? (JSON.parse(manifest).scripts ?? {}) : {};
  for (const name of ["dev", "start", "serve"]) {
    if (scripts[name]) return `${manager} run ${name}`;
  }
  if (await stat(join(cwd, "index.html")).catch(() => null)) return null;
  throw new UserError(`No "dev", "start" or "serve" script and no index.html in ${cwd}. Say how to start the app with --cmd.`);
}

async function freePort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const responds = (url: string) =>
  fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) }).then(() => true, () => false);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Run a dev server and wait until it answers. `{port}` in the command becomes a free port. */
export async function startCommand(cwd: string, command: string, timeout: number, signal?: AbortSignal): Promise<Server> {
  const port = await freePort();
  const child = spawn(command.replaceAll("{port}", String(port)), {
    cwd,
    shell: true,
    // Its own process group, so stopping it also stops what it started.
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: String(port), BROWSER: "none" },
  });

  let output = "";
  let exited = false;
  const collect = (chunk: Buffer) => (output = (output + chunk).slice(-20_000));
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const closed = new Promise<void>((resolve) => {
    child.once("error", (error) => {
      output += error.message;
      exited = true;
      resolve();
    });
    child.once("exit", () => {
      exited = true;
      resolve();
    });
  });

  const kill = (name: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(name);
      else process.kill(-child.pid!, name);
    } catch {
      // Already gone.
    }
  };
  const stop = async () => {
    kill("SIGTERM");
    await Promise.race([closed, sleep(3000)]);
    kill("SIGKILL");
  };

  const tail = () => stripVTControlCharacters(output).trim().split("\n").slice(-15).join("\n");
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      await stop();
      throw signal.reason;
    }
    if (exited) {
      await stop();
      throw new UserError(`"${command}" stopped before the app was ready:\n${tail()}`);
    }
    // Some servers ignore PORT and print the address they picked instead.
    for (const url of [findLocalUrl(output), `http://localhost:${port}/`]) {
      if (url && (await responds(url))) return { url, stop };
    }
    await sleep(150);
  }
  await stop();
  throw new UserError(`"${command}" did not answer within ${timeout / 1000}s:\n${tail()}`);
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/** Serve a plain folder of HTML files, on this computer only. */
export async function serveFolder(root: string): Promise<Server> {
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
      let file = normalize(join(root, path));
      if (file !== normalize(root) && !file.startsWith(normalize(root + sep))) throw new Error("outside the folder");
      if ((await stat(file)).isDirectory()) file = join(file, "index.html");
      await stat(file);
      response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      createReadStream(file).pipe(response);
    } catch {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
