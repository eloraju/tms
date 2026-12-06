// A real repository for the stack commands' tests, with a bare repository
// as its origin, so a test sees a real restack and a real push state. Not a
// test of its own.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Gh, Git } from "../shared.ts";

/** Runs git for real, in the working folder `cwd`. */
export function realGit(cwd: string): Git {
  return async (args) => {
    const out = await Bun.$`git ${args}`.cwd(cwd).quiet().nothrow();
    return { exitCode: out.exitCode, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
  };
}

/**
 * A gh runner that runs the executable script `gh` in the working folder
 * `cwd`, with `env` over the test's environment: a fake gh written as a
 * script, so that it can act on the repository with git as the real one
 * does.
 */
export function scriptGh(gh: string, cwd: string, env: Record<string, string>): Gh {
  return async (args) => {
    const out = await Bun.$`${gh} ${args}`.cwd(cwd).env({ ...process.env, ...env }).quiet().nothrow();
    return { exitCode: out.exitCode, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
  };
}

export type Scratch = {
  /** The working clone. */
  dir: string;
  /** git, run in the working clone. */
  git: Git;
  /** Runs git in the working clone and fails the test when git fails. */
  sh: (...args: string[]) => Promise<string>;
  /** Commits an empty change with the subject `what` on the current branch. */
  commit: (what: string) => Promise<void>;
  /** Moves `main` on the origin by one commit, from a second clone, so the working clone has not fetched it. */
  moveBase: () => Promise<void>;
  remove: () => void;
};

const IDENTITY = [
  "-c", "user.name=Scratch", "-c", "user.email=scratch@example.test",
  "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main",
];

async function must(git: Git, args: string[]): Promise<string> {
  const out = await git([...IDENTITY, ...args]);
  if (out.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr.trim()}`);
  return out.stdout.trim();
}

/** A bare origin with one commit on `main`, and a clone of it on `main`. */
export async function scratch(): Promise<Scratch> {
  const root = mkdtempSync(join(tmpdir(), "stack-spec-"));
  const origin = join(root, "origin.git");
  const dir = join(root, "work");
  const other = join(root, "other");
  const atRoot = realGit(root);
  await must(atRoot, ["init", "-q", "--bare", origin]);
  await must(atRoot, ["clone", "-q", origin, dir]);
  const git = realGit(dir);
  const sh = (...args: string[]) => must(git, args);
  const commit = async (what: string) => void (await sh("commit", "-q", "--allow-empty", "-m", what));
  await sh("symbolic-ref", "HEAD", "refs/heads/main");
  await commit("base");
  await sh("push", "-q", "origin", "main");
  return {
    dir,
    git,
    sh,
    commit,
    moveBase: async () => {
      await must(atRoot, ["clone", "-q", "--branch", "main", origin, other]);
      const there = realGit(other);
      await must(there, ["commit", "-q", "--allow-empty", "-m", "moved base"]);
      await must(there, ["push", "-q", "origin", "main"]);
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * Builds a stack on `main`: each branch is created from the one below it,
 * with one commit, and pushed. Ends on the top branch.
 */
export async function stackOf(s: Scratch, ...branches: string[]): Promise<void> {
  let below = "main";
  for (const branch of branches) {
    await s.sh("checkout", "-q", "-b", branch, below);
    await s.commit(branch);
    await s.sh("push", "-q", "origin", branch);
    below = branch;
  }
}

/** What `gh stack view --json` prints for a stack of `branches` on `trunk`. */
export function viewJson(trunk: string, branches: string[], current = branches[branches.length - 1]) {
  return JSON.stringify({
    trunk,
    currentBranch: current,
    branches: branches.map((name) => ({
      name,
      base: "0000000000000000000000000000000000000000",
      isCurrent: name === current,
      isMerged: false,
      isQueued: false,
      needsRebase: false,
    })),
  });
}

/**
 * A fake gh that answers `stack view --json` with `answer`, and records every
 * call. Anything else it is asked fails the test.
 */
export function fakeStackGh(answer: { exitCode: number; stdout?: string; stderr?: string }) {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    if (args.join(" ") !== "stack view --json") throw new Error(`unexpected gh ${args.join(" ")}`);
    return { exitCode: answer.exitCode, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" };
  };
  return { gh, calls };
}
