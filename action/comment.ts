/** Shows the images in a comment on the pull request. Runs in GitHub Actions, see action.yml. */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

interface PullRequest {
  number: number;
  head: { sha: string };
}

interface Comment {
  id: number;
  body?: string;
  html_url: string;
  user: { login: string } | null;
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const repository = env("GITHUB_REPOSITORY");
const folder = env("WASNOW_FOLDER");
const key = env("WASNOW_KEY");
const pull: PullRequest = JSON.parse(await readFile(env("GITHUB_EVENT_PATH"), "utf8")).pull_request;

async function request(method: string, path: string, body?: object): Promise<Response> {
  return fetch(`${env("GITHUB_API_URL")}/repos/${repository}/${path}`, {
    method,
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env("GITHUB_TOKEN")}` },
    body: body ? JSON.stringify(body) : null,
  });
}

async function read<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  if (response.status === 403) {
    throw new Error('GitHub refused the token. The job needs these permissions: "contents: write" and "pull-requests: write".');
  }
  throw new Error(`GitHub answered ${response.status} for ${new URL(response.url).pathname}: ${await response.text()}`);
}

const api = async <T>(method: string, path: string, body?: object) => read<T>(await request(method, path, body));

/**
 * Store the images in the repository and return the commit they are in.
 *
 * GitHub has no upload for images that accepts the token of a workflow. The commit
 * has no parent and its ref is not a branch, so nobody gets the images with a clone.
 */
async function store(images: string[]): Promise<string> {
  const tree = [];
  for (const path of images) {
    const content = await readFile(join(folder, path), "base64");
    const { sha } = await api<{ sha: string }>("POST", "git/blobs", { content, encoding: "base64" });
    tree.push({ path, mode: "100644", type: "blob", sha });
  }
  const { sha: treeSha } = await api<{ sha: string }>("POST", "git/trees", { tree });
  const { sha } = await api<{ sha: string }>("POST", "git/commits", {
    message: `Images of pull request ${pull.number}`,
    tree: treeSha,
    parents: [],
  });

  const ref = `wasnow/${pull.number}/${key}`;
  const created = await request("POST", "git/refs", { ref: `refs/${ref}`, sha });
  // It exists since an earlier push to this pull request.
  if (created.status === 422) await api("PATCH", `git/refs/${ref}`, { sha, force: true });
  else await read(created);
  return sha;
}

const marker = `<!-- wasnow:${key} -->`;

async function findComment(): Promise<Comment | undefined> {
  for (let page = 1; ; page++) {
    const comments = await api<Comment[]>("GET", `issues/${pull.number}/comments?per_page=100&page=${page}`);
    // Only our own: anyone can write the marker in a comment.
    const found = comments.find((comment) => comment.user?.login === "github-actions[bot]" && comment.body?.startsWith(marker));
    if (found || comments.length < 100) return found;
  }
}

async function main(): Promise<void> {
  const images = (await readdir(folder)).filter((name) => name.endsWith(".png")).sort();
  const comment = await findComment();
  if (!images.length && !comment) return console.log("No visible change, so there is nothing to comment.");

  let text = `No visible change in ${pull.head.sha}.`;
  if (images.length) {
    const commit = await store(images);
    const url = (name: string) => `${env("GITHUB_SERVER_URL")}/${repository}/blob/${commit}/${encodeURIComponent(name)}?raw=true`;
    text = images.map((name) => `![Before and after: ${name.replace(/\.png$/, "")}](${url(name)})`).join("\n\n");
    text += `\n\nBefore and after ${pull.head.sha}, made with [wasnow](https://github.com/DafaZakhulhaq27/wasnow).`;
  }
  const body = `${marker}\n${text}`;
  const saved = comment
    ? await api<Comment>("PATCH", `issues/comments/${comment.id}`, { body })
    : await api<Comment>("POST", `issues/${pull.number}/comments`, { body });
  console.log(saved.html_url);
}

await main().catch((error: Error) => {
  process.exitCode = 1;
  console.log(`::error::${error.message.replaceAll("\n", " ")}`);
});
