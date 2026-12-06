// stack push: push every branch of the current stack with `gh stack push`,
// then read stack status and answer with it, so whether each head now equals
// its remote head is looked up, not taken from what the push said.
//
// `gh stack push` pushes each branch with its own --force-with-lease and is
// not atomic: some branches may move while others are refused, and it has
// reported success with nothing pushed. So the answer is stack status's, and
// the command fails, naming them, when any branch is still not pushed,
// whatever `gh stack push` reported, saying for each whether origin is
// ahead, behind or apart. On "no stack yet" it refuses and pushes nothing,
// and so it does when origin is ahead of a local branch: a push with a lease
// could then discard commits on origin, of a branch below the top as well.
// It does not restack: a branch that needs one is pushed as it is and shows
// as needing one.
import { NO_STACK, status, type BranchState, type StackState } from "./status.ts";
import type { Gh, Git, Ran, Tool } from "../shared.ts";

/** What it answers when every branch is pushed: the stack's state, and the line saying so. */
export type Pushed = StackState & { checked: string };

type StatusOf = (gh: Gh, git: Git) => Promise<StackState | typeof NO_STACK>;

function said(out: Ran): string {
  return out.stderr.trim() || out.stdout.trim() || `exited with ${out.exitCode}`;
}

const json = (state: StackState) => JSON.stringify(state, null, 2);

/** Whether `ancestor` is an ancestor of `of`; both are commits this clone has. */
async function isAncestor(git: Git, ancestor: string, of: string): Promise<boolean> {
  const out = await git(["merge-base", "--is-ancestor", ancestor, of]);
  if (out.exitCode === 0) return true;
  if (out.exitCode === 1) return false;
  throw new Error(`git merge-base --is-ancestor ${ancestor} ${of}: ${said(out)}`);
}

/**
 * How a branch that is not pushed stands against origin. The remote head is
 * fetched by its commit, into no ref, so the lease gh stack push takes from
 * origin/<branch> is not moved.
 */
async function against(git: Git, b: BranchState): Promise<"not on origin" | "ahead" | "behind" | "apart"> {
  if (b.remote === null) return "not on origin";
  const fetched = await git(["fetch", "-q", "--no-write-fetch-head", "origin", b.remote]);
  if (fetched.exitCode !== 0) throw new Error(`git fetch -q origin ${b.remote}: ${said(fetched)}`);
  if (await isAncestor(git, b.remote, b.local)) return "ahead";
  if (await isAncestor(git, b.local, b.remote)) return "behind";
  return "apart";
}

const SAYS = {
  "not on origin": (b: string) => `${b} is not on origin`,
  ahead: (b: string) => `${b} is ahead of origin`,
  behind: (b: string) => `origin is ahead of ${b}`,
  apart: (b: string) => `${b} and origin have each commits the other has not`,
};

/** Pushes the stack and checks with stack status that every head equals its remote head. */
export async function push(gh: Gh, git: Git, statusOf: StatusOf = status): Promise<Pushed> {
  const before = await statusOf(gh, git);
  if (before === NO_STACK) {
    throw new Error(`${NO_STACK}: there is no stack to push, so nothing was pushed; call stack_push from a branch of the stack`);
  }
  const behind: string[] = [];
  for (const b of before.branches) {
    if (!b.pushed && (await against(git, b)) === "behind") behind.push(b.branch);
  }
  if (behind.length > 0) {
    throw new Error(
      `${behind.map(SAYS.behind).join("; ")}, so nothing was pushed: a push would discard ` +
        `the commits on origin. Look at what is there before you call stack_push again. Stack status:\n${json(before)}`,
    );
  }

  const out = await gh(["stack", "push"]);
  const pushFailed = out.exitCode === 0 ? "" : `gh stack push failed: ${said(out)}`;

  const after = await statusOf(gh, git);
  if (after === NO_STACK) {
    throw new Error(
      `after gh stack push, stack status says "${NO_STACK}"${pushFailed ? `; ${pushFailed}` : ""}. ` +
        "Check out the top branch of the stack and call stack_status",
    );
  }
  const missed = after.branches.filter((b) => !b.pushed);
  if (missed.length > 0) {
    const names = missed.map((b) => b.branch);
    const how: string[] = [];
    for (const b of missed) how.push(SAYS[await against(git, b)](b.branch));
    throw new Error(
      `${names.join(", ")} ${names.length === 1 ? "is" : "are"} not pushed (${how.join("; ")})` +
        `${pushFailed ? `; ${pushFailed}` : `, though gh stack push reported success`}. ` +
        `Look at why, then call stack_push again. ` +
        `Stack status:\n${json(after)}`,
    );
  }
  return {
    checked: pushFailed
      ? `every branch is pushed, though ${pushFailed}`
      : "every branch is pushed",
    ...after,
  };
}

export const tool: Tool = {
  name: "stack_push",
  description:
    "Pushes every branch of the current stack with gh stack push, then answers with stack " +
    "status: every branch bottom up with its local head, its head on origin and whether the " +
    "two are equal (pushed). Call it after a commit, and whenever stack_status shows a " +
    "branch that is not pushed. Refused, naming them, when any branch is still not pushed, " +
    'whatever gh stack push reported. Refuses "no stack yet", and a branch that origin is ' +
    "ahead of, and then pushes nothing. Does not restack: a branch that needs one is pushed " +
    "as it is.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler: ({ gh, git }) => push(gh, git),
  beforeRetry: "call stack_status to see which branches are pushed before you call stack_push again",
};
