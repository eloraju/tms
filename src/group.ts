import { dirname, relative, isAbsolute } from "node:path";
import type { Config } from "./config";

export const HOME_GROUP = "~";

export type GroupOptions = Pick<Config["tree"], "reposRoot" | "skipDirs">;

/**
 * Tree path for a session, from its pane path and the root of the repo the pane is in (`null`
 * outside git; see repoRoot). The path is made relative to the repos root and skip dirs are
 * dropped. Anything outside the repos root goes under `~`.
 */
export function groupPath(
  panePath: string,
  repoRoot: string | null,
  { reposRoot, skipDirs }: GroupOptions,
): string[] {
  const path = repoRoot ?? panePath;
  const rel = relative(reposRoot, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return [HOME_GROUP];
  const segments = rel.split("/").filter((s) => s !== "" && !skipDirs.includes(s));
  return segments.length > 0 ? segments : [HOME_GROUP];
}

const repoRoots = new Map<string, Promise<string | null>>();

/**
 * Root of the repo a path is in. Folding worktrees, that's the main checkout: the parent of git's
 * common dir, which worktrees share. Otherwise it's the worktree's own top level. Memoised.
 */
export function repoRoot(path: string, foldWorktrees: boolean): Promise<string | null> {
  const key = `${foldWorktrees}:${path}`;
  let root = repoRoots.get(key);
  if (!root) {
    const args = foldWorktrees ? ["--path-format=absolute", "--git-common-dir"] : ["--show-toplevel"];
    root = (async () => {
      const proc = Bun.spawn(["git", "-C", path, "rev-parse", ...args], { stdout: "pipe", stderr: "ignore" });
      const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      if (code !== 0 || !out.trim()) return null;
      return foldWorktrees ? dirname(out.trim()) : out.trim();
    })().catch(() => null);
    repoRoots.set(key, root);
  }
  return root;
}

export async function resolveGroupPath(panePath: string, options: Config["tree"]): Promise<string[]> {
  return groupPath(panePath, await repoRoot(panePath, options.foldWorktrees), options);
}
