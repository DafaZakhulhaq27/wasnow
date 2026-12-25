import { execFile } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { UserError } from "./errors.ts";

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd, maxBuffer: 256 * 1024 * 1024 });
  return stdout.trim();
}

const tryGit = (cwd: string, ...args: string[]) => git(cwd, ...args).catch(() => null);

export interface Base {
  /** Commit the change started from. */
  commit: string;
  /** What to call it in the output, e.g. "origin/main". */
  name: string;
}

/** `upstream` comes first: in a fork, that is where the pull request goes. */
const DEFAULT_BASES = [
  "upstream/HEAD",
  "upstream/main",
  "upstream/master",
  "origin/HEAD",
  "origin/main",
  "origin/master",
  "main",
  "master",
];

export async function repoRoot(cwd: string): Promise<string> {
  const root = await tryGit(cwd, "rev-parse", "--show-toplevel");
  if (!root) throw new UserError("Not inside a git repository. To compare two running sites, pass --before-url and --after-url.");
  return root;
}

export async function resolveBase(cwd: string, requested?: string): Promise<Base> {
  for (const name of requested ? [requested] : DEFAULT_BASES) {
    const tip = await tryGit(cwd, "rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`);
    if (!tip) continue;
    // Start of the branch, not the tip: newer commits on main are not part of this change.
    const commit = (await tryGit(cwd, "merge-base", tip, "HEAD")) ?? tip;
    const head = await git(cwd, "rev-parse", "HEAD");
    if (commit === head && !(await git(cwd, "status", "--porcelain"))) {
      throw new UserError(`Nothing to compare: no commits since ${name} and no uncommitted changes. Pick another starting point with --base.`);
    }
    return { commit, name: commit === head ? "the last commit" : name };
  }
  throw new UserError(requested ? `Unknown git ref: ${requested}` : "Could not find a main branch. Pass one with --base.");
}

const LOCKFILES = {
  "pnpm-lock.yaml": { name: "pnpm", install: ["install", "--frozen-lockfile"] },
  "yarn.lock": { name: "yarn", install: ["install"] },
  "bun.lock": { name: "bun", install: ["install", "--frozen-lockfile"] },
  "bun.lockb": { name: "bun", install: ["install", "--frozen-lockfile"] },
  "package-lock.json": { name: "npm", install: ["ci"] },
} as const;

type Lockfile = keyof typeof LOCKFILES;

const exists = (path: string) => stat(path).then(() => true, () => false);

/** Nearest lockfile, looking from `cwd` up to the repository root. */
async function findLockfile(cwd: string, root: string): Promise<{ dir: string; file: Lockfile } | null> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    for (const file of Object.keys(LOCKFILES) as Lockfile[]) {
      if (await exists(join(dir, file))) return { dir, file };
    }
    if (dir === root || dir === dirname(dir)) return null;
  }
}

export async function packageManager(cwd: string, root: string): Promise<string> {
  const lock = await findLockfile(cwd, root);
  return lock ? LOCKFILES[lock.file].name : "npm";
}

/** Untracked things the old version needs to run: installed packages and .env files. */
async function findLocalFiles(root: string) {
  const modules: string[] = [];
  const env: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const path = join(dir, entry.name);
        if (entry.name === "node_modules") modules.push(path);
        else if (entry.isFile() && /^\.env(\.|$)/.test(entry.name)) env.push(path);
        else if (entry.isDirectory() && !entry.name.startsWith(".") && depth < 4) await walk(path, depth + 1);
      }),
    );
  }
  await walk(root, 0);
  return { modules, env };
}

/** Copy a directory, sharing disk blocks with the original where the file system can. */
async function cloneDirectory(from: string, to: string): Promise<void> {
  if (process.platform === "darwin") await run("cp", ["-Rc", from, to]);
  else if (process.platform === "linux") await run("cp", ["-RP", "--reflink=auto", from, to]);
  else await cp(from, to, { recursive: true, verbatimSymlinks: true });
}

export interface Checkout {
  /** The folder in the old version that matches `cwd`. */
  cwd: string;
  remove(): Promise<void>;
}

/** Check out `commit` in a temporary folder, ready to run. The user's own files stay untouched. */
export async function checkoutBase(cwd: string, root: string, commit: string): Promise<Checkout> {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "wasnow-")));
  const dir = join(parent, "base");
  const remove = async () => {
    await tryGit(root, "worktree", "remove", "--force", dir);
    await rm(parent, { recursive: true, force: true, maxRetries: 3 });
    await tryGit(root, "worktree", "prune");
  };

  try {
    // Hooks off: a post-checkout hook could install packages or change files.
    await git(root, "-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", dir, commit);

    const { modules, env } = await findLocalFiles(root);
    for (const file of env) {
      const target = join(dir, relative(root, file));
      if ((await exists(dirname(target))) && !(await exists(target))) await cp(file, target);
    }

    const lock = await findLockfile(cwd, root);
    if (lock) {
      const lockPath = join(relative(root, lock.dir), lock.file);
      const old = await readFile(join(dir, lockPath)).catch(() => null);
      if (old && !old.equals(await readFile(join(root, lockPath)))) {
        const { name, install } = LOCKFILES[lock.file];
        await run(name, [...install], { cwd: dirname(join(dir, lockPath)), maxBuffer: 256 * 1024 * 1024 }).catch((error) => {
          throw new UserError(`Dependencies changed, and installing the old ones with ${name} failed:\n${String(error.stderr || error.message).trim()}`);
        });
        return { cwd: join(dir, relative(root, cwd)), remove };
      }
    }
    for (const from of modules) {
      const target = join(dir, relative(root, from));
      if (await exists(dirname(target))) await cloneDirectory(from, target);
    }
    return { cwd: join(dir, relative(root, cwd)), remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
