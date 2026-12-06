// stack status: every branch of the current stack, bottom up, with whether
// it needs a restack and whether its local head equals its remote head; or
// "no stack yet" on a detached HEAD or a branch in no stack.
//
// A branch's parent is origin/<base> for the bottom branch and the branch
// below it for every other. It needs a restack when it does not contain its
// parent. The base is fetched first, so a base that moved on GitHub shows.
import type { Gh, Git, Ran, Tool } from "../shared.ts";

export const NO_STACK = "no stack yet";

export type BranchState = {
  branch: string;
  parent: string;
  needsRestack: boolean;
  local: string;
  /** The branch's head on origin; null when it is not on origin. */
  remote: string | null;
  pushed: boolean;
};

export type StackState = { base: string; branches: BranchState[] };

/**
 * What `gh stack view --json` prints, as far as this reads it: the base as
 * `trunk`, and the branches bottom up, as seen on a scratch stack.
 */
type View = { trunk: string; branches: { name: string }[] };

// What gh stack says when the current branch is in no stack, the trunk
// included, and in a repository that never had one. On a detached HEAD it
// fails before that, which git answers first.
const NOT_IN_A_STACK = /is not part of a stack/;

function failed(what: string, out: Ran): Error {
  return new Error(`${what}: ${out.stderr.trim() || out.stdout.trim() || `exited with ${out.exitCode}`}`);
}

async function must(git: Git, args: string[]): Promise<string> {
  const out = await git(args);
  if (out.exitCode !== 0) throw failed(`git ${args.join(" ")}`, out);
  return out.stdout.trim();
}

/** The current stack's base and branches, bottom up; null when there is none. */
async function view(gh: Gh, git: Git): Promise<View | null> {
  // gh stack refuses a detached HEAD; that is no stack, not a failure.
  // symbolic-ref -q exits 1 only for a detached HEAD; any other failure,
  // such as no repository, is git's and an error.
  const head = await git(["symbolic-ref", "-q", "HEAD"]);
  if (head.exitCode === 1) return null;
  if (head.exitCode !== 0) throw failed("git symbolic-ref -q HEAD", head);
  const out = await gh(["stack", "view", "--json"]);
  if (out.exitCode !== 0) {
    if (NOT_IN_A_STACK.test(out.stderr + out.stdout)) return null;
    throw failed("gh stack view", out);
  }
  let parsed: View;
  try {
    parsed = JSON.parse(out.stdout) as View;
  } catch {
    throw new Error(`gh stack view did not print JSON: ${out.stdout.trim().slice(0, 200)}`);
  }
  if (typeof parsed.trunk !== "string" || !Array.isArray(parsed.branches)) {
    throw new Error("gh stack view printed no trunk or no branches");
  }
  return parsed;
}

/** The heads of every branch on origin, by branch name. */
async function remoteHeads(git: Git): Promise<Map<string, string>> {
  const heads = new Map<string, string>();
  for (const line of (await must(git, ["ls-remote", "--heads", "origin"])).split("\n")) {
    const [sha, ref] = line.split("\t");
    if (sha && ref?.startsWith("refs/heads/")) heads.set(ref.slice("refs/heads/".length), sha);
  }
  return heads;
}

/** Whether `branch` contains `parent`; both are full ref names, so a tag of the same name is not read. */
async function contains(git: Git, parent: string, branch: string): Promise<boolean> {
  const out = await git(["merge-base", "--is-ancestor", parent, branch]);
  if (out.exitCode === 0) return true;
  if (out.exitCode === 1) return false;
  throw failed(`git merge-base --is-ancestor ${parent} ${branch}`, out);
}

/** The state of the current stack, or "no stack yet". */
export async function status(gh: Gh, git: Git): Promise<StackState | typeof NO_STACK> {
  const stack = await view(gh, git);
  if (!stack) return NO_STACK;
  const base = stack.trunk;
  // Into origin/<base> by name, so a clone whose refspec leaves the base
  // out is not compared against a stale copy.
  await must(git, ["fetch", "-q", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  const remotes = await remoteHeads(git);
  const branches: BranchState[] = [];
  let parent = `origin/${base}`;
  let parentRef = `refs/remotes/origin/${base}`;
  for (const { name: branch } of stack.branches) {
    const ref = `refs/heads/${branch}`;
    const found = await git(["rev-parse", "--verify", "-q", ref]);
    if (found.exitCode !== 0) throw new Error(`the stack names ${branch}, but there is no local branch ${branch}`);
    const local = found.stdout.trim();
    const remote = remotes.get(branch) ?? null;
    branches.push({
      branch,
      parent,
      needsRestack: !(await contains(git, parentRef, ref)),
      local,
      remote,
      pushed: local === remote,
    });
    parent = branch;
    parentRef = ref;
  }
  return { base, branches };
}

export const tool: Tool = {
  name: "stack_status",
  description:
    "The state of the current stack, as JSON: its base, and every branch bottom up with " +
    "its parent, whether it needs a restack (it does not contain its parent; the bottom " +
    "branch's parent is origin/<base>, fetched first), its local head, its head on origin " +
    '(null when not there) and whether the two are equal (pushed). Answers "no stack yet" ' +
    "on a detached HEAD or a branch in no stack. Call it from a branch of the stack before " +
    "stack_branch_create, stack_push or stack_move, and to see where the branches are after one " +
    "of them was refused.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler: ({ gh, git }) => status(gh, git),
};
