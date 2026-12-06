// stack_branch_create: create a scene's branch from its issue, on top of
// the stack, or starting the stack on its base, and check that it is there.
//
// It refuses, changing nothing, a name that is not <type>/<scene>-<short>,
// a branch that already exists, a base given where a stack exists or missing
// where none does, and a stack that needs a restack or whose top branch is
// not pushed. Once it has begun it undoes nothing: a step that fails, or a
// check that fails afterwards, is reported with what was already done.
import { NO_STACK, status, type StackState } from "./status.ts";
import { maybeText, text, wholeNumber, type Gh, type Git, type Ran, type Tool } from "../shared.ts";

/** The conventional-commit types a scene's branch may start with. */
export const TYPES = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"] as const;

export type BranchInput = { scene: number; name: string; base?: string };

/** What it answers once the branch is in the stack: the stack's state, and the line saying so. */
export type Placed = StackState & { placed: string };

type StatusOf = (gh: Gh, git: Git) => Promise<StackState | typeof NO_STACK>;

function said(out: Ran): string {
  return out.stderr.trim() || out.stdout.trim() || `exited with ${out.exitCode}`;
}

const json = (state: StackState) => JSON.stringify(state, null, 2);

/** Refuses a name that is not `<type>/<scene>-<short-name>`. */
function checkName(scene: number, name: string) {
  const pattern = new RegExp(`^(${TYPES.join("|")})/${scene}-[a-z0-9]+(-[a-z0-9]+)*$`);
  if (!pattern.test(name)) {
    throw new Error(
      `"${name}" is not a branch name for scene ${scene}: it must be <type>/${scene}-<short-name>, ` +
        `where the type is one of ${TYPES.join(", ")} and the short name is lowercase words joined by "-"; ` +
        `call stack_branch_create again with such a name`,
    );
  }
}

/** Refuses a branch that already exists, here or on origin. */
async function checkNew(git: Git, name: string) {
  const local = await git(["rev-parse", "--verify", "-q", `refs/heads/${name}`]);
  if (local.exitCode === 0) throw new Error(`the branch ${name} already exists locally: call stack_status to see whether it is in the stack`);
  // Exit 1 is "no such ref"; anything else is git failing, not an answer.
  if (local.exitCode !== 1) throw new Error(`git rev-parse --verify -q refs/heads/${name}: ${said(local)}`);
  const remote = await git(["ls-remote", "--heads", "origin", `refs/heads/${name}`]);
  if (remote.exitCode !== 0) throw new Error(`git ls-remote --heads origin: ${said(remote)}`);
  if (remote.stdout.trim() !== "") throw new Error(`the branch ${name} already exists on origin: look with gh issue develop --list before you choose a name`);
}

/** Refuses a stack that needs a restack or whose top branch is not pushed. */
function checkReady(state: StackState): string {
  const top = state.branches[state.branches.length - 1];
  if (!top) throw new Error(`the stack on ${state.base} has no branches:\n${json(state)}`);
  const behind = state.branches.filter((b) => b.needsRestack).map((b) => b.branch);
  if (behind.length > 0) {
    throw new Error(
      `${behind.join(", ")} ${behind.length === 1 ? "needs" : "need"} a restack: restack as "The stack" ` +
        `in the conventions shows, then call stack_branch_create again. Stack status:\n${json(state)}`,
    );
  }
  if (!top.pushed) {
    throw new Error(
      `the top branch ${top.branch} is not pushed: call stack_push, then call stack_branch_create again. ` +
        `Stack status:\n${json(state)}`,
    );
  }
  return top.branch;
}

async function must(run: Gh | Git, what: string, args: string[], done: string): Promise<string> {
  const out = await run(args);
  if (out.exitCode !== 0) throw new Error(`${what} ${args.join(" ")}: ${said(out)}${done ? `. ${done}` : ""}`);
  return out.stdout;
}

/**
 * Creates the scene's branch from its issue: on the top of the stack, or,
 * with no stack yet, starting one on `base`. Then checks with stack status
 * that it is the top branch on the right parent, and with gh that the issue
 * names it.
 */
export async function sceneBranch(
  gh: Gh,
  git: Git,
  { scene, name, base }: BranchInput,
  statusOf: StatusOf = status,
): Promise<Placed> {
  checkName(scene, name);
  if (base === "") throw new Error("base is empty: give the base branch, or leave base out");
  await checkNew(git, name);

  const before = await statusOf(gh, git);
  let parent: string;
  if (before === NO_STACK) {
    if (base === undefined) {
      throw new Error(
        "no stack yet: this scene starts the stack, so give base, from the `Base branch:` line " +
          "in the Approach of the chapter's first scene, and call stack_branch_create again",
      );
    }
    await must(
      gh,
      "gh",
      ["issue", "develop", String(scene), "--name", name, "--base", base, "--checkout"],
      `${name} may already exist on origin and be linked to #${scene}: look with gh issue develop --list ${scene}`,
    );
    await must(
      gh,
      "gh",
      ["stack", "init", "--base", base, name],
      `${name} was created from #${scene} on ${base} and checked out, but is in no stack`,
    );
    parent = `origin/${base}`;
  } else {
    if (base !== undefined) {
      throw new Error(
        `a stack on ${before.base} exists, so the branch goes on its top and takes no base: call stack_branch_create again without base`,
      );
    }
    const top = checkReady(before);
    // gh issue develop without --checkout does not read the current branch,
    // so the checkout waits until the branch exists: a failure before it
    // leaves the worktree where it was.
    await must(gh, "gh", ["issue", "develop", String(scene), "--name", name, "--base", top], "");
    await must(
      git,
      "git",
      ["checkout", "-q", top],
      `${name} was created on origin from #${scene} on ${top}, but is not in the stack`,
    );
    await must(
      gh,
      "gh",
      ["stack", "add", name],
      `${name} was created on origin from #${scene} on ${top}, but is not in the stack`,
    );
    parent = top;
  }

  const after = await statusOf(gh, git);
  const failed: string[] = [];
  if (after === NO_STACK) {
    failed.push(`stack status says "${NO_STACK}"`);
  } else {
    const top = after.branches[after.branches.length - 1];
    if (top?.branch !== name) failed.push(`the top branch is ${top?.branch ?? "none"}, not ${name}`);
    else if (top.parent !== parent) failed.push(`${name} sits on ${top.parent}, not on ${parent}`);
  }
  const listed = await gh(["issue", "develop", "--list", String(scene)]);
  if (listed.exitCode !== 0) {
    failed.push(`gh issue develop --list ${scene}: ${said(listed)}`);
  } else if (!listed.stdout.split("\n").some((line) => line.split("\t")[0]?.trim() === name)) {
    failed.push(`#${scene} does not name ${name} among its branches`);
  }
  if (failed.length > 0 || after === NO_STACK) {
    const state = after === NO_STACK ? NO_STACK : json(after);
    throw new Error(`${name} was created, but ${failed.join("; ")}. Nothing was deleted, so do not call stack_branch_create again: ` +
        `look at the stack with stack_status and at #${scene}'s branches before anything else. Stack status:\n${state}`);
  }
  return { placed: `${name} is in the stack`, ...after };
}

export const tool: Tool = {
  name: "stack_branch_create",
  description:
    "Creates a scene's branch from its issue and puts it in the chapter's stack: on top of " +
    "the stack, or, when there is no stack yet, starting one on `base`. The name must be " +
    "<type>/<scene>-<short-name> with a conventional-commit type. Call stack_status first, " +
    "from a branch of the stack: elsewhere it sees no stack. Refuses, changing nothing, " +
    "a branch that exists, a base given where a stack exists or missing where none does, and " +
    "a stack that needs a restack or whose top branch is not pushed. Answers with stack " +
    'status and "<name> is in the stack".',
  inputSchema: {
    type: "object",
    properties: {
      scene: { type: "integer", minimum: 1, description: "The scene's issue number." },
      name: { type: "string", description: "The branch, <type>/<scene>-<short-name>." },
      base: {
        type: "string",
        description:
          "Only for the scene that starts the stack: the `Base branch:` line of the chapter's first scene.",
      },
    },
    required: ["scene", "name"],
    additionalProperties: false,
  },
  handler: ({ gh, git }, input) => {
    const base = maybeText(input, "base");
    return sceneBranch(gh, git, {
      scene: wholeNumber(input, "scene"),
      name: text(input, "name"),
      ...(base === undefined ? {} : { base }),
    });
  },
  beforeRetry: "call stack_status and look whether the branch exists before you call stack_branch_create again",
};
