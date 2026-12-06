// stack move <base>: put the current stack onto <base>, the branch its own
// base has merged into, so that a base whose commits reached <base> under
// new ids is left behind in one call.
//
//   1. Check, changing nothing: the worktree is clean, there is a stack,
//      every branch of it is pushed, no branch above the bottom needs a
//      restack, the bottom branch has a PR, and the stack's base has a
//      merged PR into <base>. Merged is read from that PR, not from
//      ancestry: a squash merge brings the commits under new ids.
//   2. Rebase bottom up: `git rebase --onto <new parent> <old parent>`, the
//      new parent being origin/<base> for the bottom branch and the rebased
//      branch below for every other.
//   3. Check that each branch's changes against its parent have the same
//      patch id as before. On a conflict or a difference every branch is
//      put back at its old head and nothing is pushed.
//   4. Push every branch in one atomic push, each with a lease on its old
//      head on origin, then check with stack status that every head equals
//      its remote. A refused push puts every branch back too.
//   5. Move the stack on GitHub: `gh stack unstack`, `gh stack init --base`
//      to track the branches again at once, the bottom PR's base set to
//      <base> unless it is already, `gh stack link --base`, and
//      `gh stack submit --auto`, which records the linked stack locally.
//   6. Answer with stack status and the base of every branch's PR.
//
// Any failure in steps 2 to 4 puts every branch back; after step 4 nothing
// is. If step 5 fails the answer says which steps are done and which
// commands are left. Run again, it finds the branches already on <base>,
// skips steps 2 to 4, and does step 5 again, the base change skipped when
// it is made; once the stack is tracked on <base> with its bottom PR on it,
// only link and submit run. Before step 5 the move is recorded in the git
// config (PENDING) and cleared once step 5 is done, so a run that stopped
// after the unstack, when the stack is in no stack, goes on from init.
// Stack status cannot read a stack whose base was deleted from origin, so
// then it refuses, naming the push that puts the base back at its merged
// PR's head.
//
// The order of step 5 was tried on a scratch stack on GitHub: a PR's base cannot change while it is in a stack
// on GitHub, `init` adopts the branches with their PRs whether before or
// after `link`, and a stack linked by `link` alone is unknown to the local
// tracking, so a later `unstack` would leave it on GitHub.
import { NO_STACK, status, type StackState } from "./status.ts";
import { STOPPED, STOPPED_EXIT, text, type Gh, type Git, type Ran, type Tool } from "../shared.ts";

/** The base of one branch's PR on GitHub, after the move. */
export type PrBase = { branch: string; pr: number; base: string };

/** What it answers once the stack is on its new base. */
export type Moved = StackState & { moved: string; prs: PrBase[] };

type StatusOf = (gh: Gh, git: Git) => Promise<StackState | typeof NO_STACK>;

/** What `gh stack view --json` prints, as far as this reads it: the base, and each branch's PR. */
type View = { trunk: string; branches: { name: string; pr?: { number?: number } | null }[] };

function said(out: Ran): string {
  return out.stderr.trim() || out.stdout.trim() || `exited with ${out.exitCode}`;
}

const json = (state: StackState) => JSON.stringify(state, null, 2);

async function must(git: Git, args: string[]): Promise<string> {
  const out = await git(args);
  if (out.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${said(out)}`);
  return out.stdout.trim();
}

async function mustGh(gh: Gh, args: string[]): Promise<string> {
  const out = await gh(args);
  if (out.exitCode !== 0) throw new Error(`gh ${args.join(" ")}: ${said(out)}`);
  return out.stdout.trim();
}

/** Whether `ancestor` is an ancestor of `of`. */
async function isAncestor(git: Git, ancestor: string, of: string): Promise<boolean> {
  const out = await git(["merge-base", "--is-ancestor", ancestor, of]);
  if (out.exitCode === 0) return true;
  if (out.exitCode === 1) return false;
  throw new Error(`git merge-base --is-ancestor ${ancestor} ${of}: ${said(out)}`);
}

// `git diff <parent>...<head> | git patch-id --stable`, through a git alias
// so that the pipe needs no shell of ours: the runner takes arguments only.
// The three dots diff from the merge base, which is <parent> wherever the
// branch contains it, and are what the rebase replays where it does not.
const PATCH_ID = [
  "-c",
  'alias.harness-patch-id=!f() { git diff --no-ext-diff --no-color --binary "$1...$2" | git patch-id --stable; }; f',
  "harness-patch-id",
];

/** The patch id of `head`'s changes against `parent`; "" when there are none. */
async function patchId(git: Git, parent: string, head: string): Promise<string> {
  return (await must(git, [...PATCH_ID, parent, head])).split(" ")[0] ?? "";
}

// What gh stack says when the current branch is in no stack.
const NOT_IN_A_STACK = /is not part of a stack/;

/** The stack's base and each branch's PR number, by branch name; null when there is no stack. */
async function readView(gh: Gh): Promise<{ trunk: string; prs: Map<string, number> } | null> {
  const ran = await gh(["stack", "view", "--json"]);
  if (ran.exitCode !== 0) {
    if (NOT_IN_A_STACK.test(ran.stderr + ran.stdout)) return null;
    throw new Error(`gh stack view --json: ${said(ran)}`);
  }
  let view: View;
  try {
    view = JSON.parse(ran.stdout) as View;
  } catch {
    throw new Error(`gh stack view did not print JSON: ${ran.stdout.trim().slice(0, 200)}`);
  }
  const prs = new Map<string, number>();
  for (const b of view.branches ?? []) {
    if (typeof b.pr?.number === "number") prs.set(b.name, b.pr.number);
  }
  return { trunk: view.trunk, prs };
}

async function prNumbers(gh: Gh): Promise<Map<string, number>> {
  const view = await readView(gh);
  if (!view) throw new Error(`gh stack view says the branch is not part of a stack`);
  return view.prs;
}

/** The merged PR from `from` into `into`, with its head commit; null when there is none. */
async function mergedPr(gh: Gh, from: string, into: string): Promise<{ number: number; headRefOid: string } | null> {
  const out = await mustGh(gh, [
    "pr", "list", "--head", from, "--base", into, "--state", "merged", "--json", "number,headRefOid",
  ]);
  let list: { number: number; headRefOid: string }[];
  try {
    list = JSON.parse(out || "[]");
  } catch {
    throw new Error(`gh pr list did not print JSON: ${out.slice(0, 200)}`);
  }
  return Array.isArray(list) && list.length > 0 ? list[0]! : null;
}

const notMerged = (from: string, into: string) =>
  new Error(
    `${from} has not merged into ${into}: there is no merged PR from ${from} into ${into}, so nothing was moved: ` +
      `give base the branch ${from} merged into, or wait until its PR has merged`,
  );

/** The base of PR `pr` on GitHub. */
const prBaseOf = (gh: Gh, pr: number) =>
  mustGh(gh, ["pr", "view", String(pr), "--json", "baseRefName", "--jq", ".baseRefName"]);

/** The branch checked out now, or null on a detached HEAD. */
async function currentBranch(git: Git): Promise<string | null> {
  const out = await git(["symbolic-ref", "-q", "--short", "HEAD"]);
  return out.exitCode === 0 ? out.stdout.trim() : null;
}

type Record_ = { branch: string; oldHead: string };

/**
 * Puts every branch back at its old head and checks out `start` again. The
 * worktree was clean when the move began, so a forced checkout loses nothing.
 * It tries every step whatever the one before did, and returns what failed.
 */
async function putBack(git: Git, records: Record_[], start: string): Promise<string[]> {
  const failed: string[] = [];
  const attempt = async (args: string[]) => {
    const out = await git(args);
    if (out.exitCode !== 0) failed.push(`git ${args.join(" ")}: ${said(out)}`);
  };
  // Fails when no rebase is under way, which is no failure here.
  await git(["rebase", "--abort"]);
  await attempt(["checkout", "-q", "--detach"]);
  for (const r of records) await attempt(["update-ref", `refs/heads/${r.branch}`, r.oldHead]);
  await attempt(["checkout", "-q", "-f", start]);
  return failed;
}

/** The error of a failed step 2, 3 or 4, once every branch is put back. */
async function putBackAfter(git: Git, records: Record_[], start: string, error: unknown): Promise<Error> {
  const failed = await putBack(git, records, start);
  const why = error instanceof Error ? error.message : String(error);
  if (failed.length === 0) return new Error(why);
  return new Error(
    `${why}\nPutting the branches back failed too: ${failed.join("; ")}. Their old heads: ` +
      records.map((r) => `${r.branch} ${r.oldHead}`).join(", "),
  );
}

// Where a run records, before it unstacks, the move it is making: the new
// base, the bottom PR and the branches bottom up. Once unstacked, the stack
// is in no stack until init runs, so a second run reads them from here.
const PENDING = "harness.stackmove.pending";

type Pending = { base: string; bottomPr: number; branches: string[] };

async function readPending(git: Git): Promise<Pending | null> {
  const out = await git(["config", "--get", PENDING]);
  if (out.exitCode === 1) return null;
  if (out.exitCode !== 0) throw new Error(`git config --get ${PENDING}: ${said(out)}`);
  const [base, pr, ...branches] = out.stdout.trim().split(" ");
  if (!base || !/^[1-9]\d*$/.test(pr ?? "") || branches.length === 0) return null;
  return { base, bottomPr: Number(pr), branches };
}

/**
 * Step 1: refuses, changing nothing, a move that cannot be made. Answers
 * `resume` when an earlier run of the same move unstacked the stack and
 * stopped before tracking it again.
 */
async function check(gh: Gh, git: Git, base: string, statusOf: StatusOf) {
  const dirty = await must(git, ["status", "--porcelain"]);
  if (dirty !== "") {
    throw new Error(`the worktree is not clean, so nothing was moved: commit, then call stack_move again:\n${dirty}`);
  }
  const start = await currentBranch(git);
  const noStack = new Error(`${NO_STACK}: there is no stack to move, so nothing was moved; call stack_move from a branch of the stack`);
  if (!start) throw noStack;
  const view = await readView(gh);
  if (!view) {
    const pending = await readPending(git);
    if (pending && pending.base === base && pending.branches.includes(start)) return { resume: pending } as const;
    throw noStack;
  }
  // Stack status fetches the stack's base, so it cannot read a stack whose
  // base was deleted from origin when its PR merged.
  if (view.trunk !== base) {
    const gone = (await must(git, ["ls-remote", "--heads", "origin", `refs/heads/${view.trunk}`])) === "";
    if (gone) {
      const pr = await mergedPr(gh, view.trunk, base);
      if (!pr) throw notMerged(view.trunk, base);
      throw new Error(
        `${view.trunk} merged into ${base} in PR #${pr.number} and is no longer on origin, so stack status ` +
          `cannot read the stack and nothing was moved. Put it back at the PR's head with ` +
          `\`git push origin ${pr.headRefOid}:refs/heads/${view.trunk}\` and call stack_move again.`,
      );
    }
  }
  const state = await statusOf(gh, git);
  if (state === NO_STACK) throw noStack;
  if (state.branches.length === 0) throw new Error(`the stack on ${state.base} has no branches`);

  const unpushed = state.branches.filter((b) => !b.pushed).map((b) => b.branch);
  if (unpushed.length > 0) {
    throw new Error(
      `${unpushed.join(", ")} ${unpushed.length === 1 ? "is" : "are"} not pushed, so nothing was moved: ` +
        `call stack_push, then call stack_move again. Stack status:\n${json(state)}`,
    );
  }
  const behind = state.branches.slice(1).filter((b) => b.needsRestack).map((b) => b.branch);
  if (behind.length > 0) {
    throw new Error(
      `${behind.join(", ")} ${behind.length === 1 ? "does" : "do"} not contain the branch below, so ` +
        `nothing was moved: restack as "The stack" in the conventions shows, then call stack_move again. Stack status:\n${json(state)}`,
    );
  }
  const prs = view.prs;
  const bottom = state.branches[0]!.branch;
  const bottomPr = prs.get(bottom);
  if (bottomPr === undefined) {
    throw new Error(`${bottom}, the bottom branch, has no PR, so nothing was moved: open the PRs with gh stack submit --auto, then call stack_move again`);
  }
  // A stack tracked on <base> whose bottom PR is on <base> too is moved but
  // for the link: only link and submit run again, which change nothing on a
  // stack that is linked already. It is never unstacked.
  let linkOnly = false;
  if (state.base === base) {
    linkOnly = (await prBaseOf(gh, bottomPr)) === base;
  } else if (!(await mergedPr(gh, state.base, base))) {
    throw notMerged(state.base, base);
  }
  await must(git, ["fetch", "-q", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  return { state, start, prs, bottomPr, linkOnly, resume: null };
}

/**
 * Steps 2 and 3: rebases every branch bottom up and checks its changes,
 * recording each branch's old head in `records` before it moves.
 */
async function rebase(git: Git, state: StackState, base: string, records: Record_[]): Promise<void> {
  let oldParent = `refs/remotes/origin/${state.base}`;
  let newParent = `refs/remotes/origin/${base}`;
  for (const b of state.branches) {
    const oldHead = b.local;
    records.push({ branch: b.branch, oldHead });
    const before = await patchId(git, oldParent, oldHead);
    const out = await git(["rebase", "-q", "--onto", newParent, oldParent, b.branch]);
    if (out.exitCode === STOPPED_EXIT) {
      // Not a conflict, and the branches are put back: no STOPPED, which would add the note on a write.
      throw new Error(
        `the rebase of ${b.branch} was stopped before it ended, so every branch is back at its old head and ` +
          `nothing was pushed; call stack_move again: ${said(out).replace(STOPPED, "was stopped")}`,
      );
    }
    if (out.exitCode !== 0) {
      throw new Error(
        `${b.branch} conflicts when rebased onto ${newParent.replace(/^refs\/(heads|remotes)\//, "")}, ` +
          `so every branch is back at its old head and nothing was pushed; the owner of ${b.branch} resolves it: ${said(out)}`,
      );
    }
    const newHead = await must(git, ["rev-parse", `refs/heads/${b.branch}`]);
    const after = await patchId(git, newParent, newHead);
    if (after !== before) {
      throw new Error(
        `${b.branch}'s changes against the branch below would differ after the move ` +
          `(patch id ${before || "of no changes"} before, ${after || "of no changes"} after), ` +
          `so every branch is back at its old head and nothing was pushed; look at ${b.branch} before anything else`,
      );
    }
    oldParent = oldHead;
    newParent = `refs/heads/${b.branch}`;
  }
}

/**
 * A push that was stopped before it ended: origin may have taken it, so the
 * branches are not put back, or they would differ from origin.
 */
class PushStopped extends Error {}

/** Step 4: one atomic push, each branch with a lease on its old head on origin. */
async function pushAll(git: Git, state: StackState, start: string) {
  const leases = state.branches.map((b) => `--force-with-lease=refs/heads/${b.branch}:${b.remote}`);
  const refs = state.branches.map((b) => `refs/heads/${b.branch}:refs/heads/${b.branch}`);
  const out = await git(["push", "-q", "--atomic", ...leases, "origin", ...refs]);
  if (out.exitCode === STOPPED_EXIT) {
    throw new PushStopped(
      `the push of the rebased branches was stopped before it ended, so origin may have taken it, and the ` +
        `branches were not put back. Call stack_status: where every branch is pushed, call stack_move again ` +
        `to go on; where none is, put them back at their old heads with \`git checkout -q --detach\`, ` +
        state.branches.map((b) => `\`git update-ref refs/heads/${b.branch} ${b.local}\``).join(", ") +
        `, \`git checkout -q -f ${start}\`, then call stack_move again. ${said(out)}`,
    );
  }
  if (out.exitCode !== 0) {
    throw new Error(`the push was refused, so every branch is back at its old head and nothing was pushed; ` +
        `call stack_status, then stack_move again: ${said(out)}`);
  }
}

/** Step 5, run in order; a failure names what is done and the commands left. */
async function moveOnGitHub(
  gh: Gh,
  branches: string[],
  base: string,
  bottomPr: number,
  done: string[],
  from: number,
) {
  const all: { say: string; args: string[]; skip?: () => Promise<boolean> }[] = [
    { say: "unstacked the stack", args: ["stack", "unstack"] },
    { say: `tracked the stack on ${base} again`, args: ["stack", "init", "--base", base, ...branches] },
    {
      say: `set the base of PR #${bottomPr} to ${base}`,
      args: ["pr", "edit", String(bottomPr), "--base", base],
      skip: async () => (await prBaseOf(gh, bottomPr)) === base,
    },
    { say: "linked the stack on GitHub", args: ["stack", "link", "--base", base, ...branches] },
    { say: "recorded the linked stack locally", args: ["stack", "submit", "--auto"] },
  ];
  const steps = all.slice(from);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    try {
      if (!(step.skip && (await step.skip()))) await mustGh(gh, step.args);
    } catch (error) {
      const left = steps.slice(i).map((s) => `gh ${s.args.join(" ")}`);
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n` +
          `Done: ${done.join("; ")}.\n` +
          `Left, in this order: ${left.join("; ")}. Call stack_move again to go on from here.`,
      );
    }
    done.push(step.say);
  }
}

/** Steps 5 and 6: the move on GitHub, recorded as pending until it is done, then the answer. */
async function finish(
  gh: Gh,
  git: Git,
  pending: Pending,
  done: string[],
  from: number,
  statusOf: StatusOf,
): Promise<Moved> {
  await must(git, ["config", PENDING, [pending.base, pending.bottomPr, ...pending.branches].join(" ")]);
  await moveOnGitHub(gh, pending.branches, pending.base, pending.bottomPr, done, from);
  await must(git, ["config", "--unset", PENDING]);

  const after = await statusOf(gh, git);
  if (after === NO_STACK) throw new Error(`after the move, stack status says "${NO_STACK}". Done: ${done.join("; ")}.`);
  const unpushed = after.branches.filter((b) => !b.pushed).map((b) => b.branch);
  if (unpushed.length > 0) {
    throw new Error(
      `${unpushed.join(", ")} ${unpushed.length === 1 ? "is" : "are"} not pushed after the move on GitHub. ` +
        `Done: ${done.join("; ")}. Stack status:\n${json(after)}`,
    );
  }
  const prs: PrBase[] = [];
  for (const [branch, pr] of await prNumbers(gh)) {
    prs.push({ branch, pr, base: await prBaseOf(gh, pr) });
  }
  return { moved: done.join("; "), ...after, prs };
}

/**
 * Whether a run that stopped in step 5 already rebased and pushed the
 * branches: the stack is tracked on <base>, or its bottom branch contains
 * origin/<base> with no merge commit above it, as a rebase leaves it. A
 * bottom branch that took <base> in by a merge is rebased.
 */
async function alreadyMoved(git: Git, state: StackState, base: string): Promise<boolean> {
  if (state.base === base) return true;
  const bottom = `refs/heads/${state.branches[0]!.branch}`;
  const onto = `refs/remotes/origin/${base}`;
  if (!(await isAncestor(git, onto, bottom))) return false;
  return (await must(git, ["rev-list", "--merges", `${onto}..${bottom}`])) === "";
}

/** Moves the current stack onto `base`, the branch its base merged into. */
export async function move(gh: Gh, git: Git, base: string, statusOf: StatusOf = status): Promise<Moved> {
  if (base.trim() === "") throw new Error("base is empty: give the branch the stack's base merged into");
  const checked = await check(gh, git, base, statusOf);
  if (checked.resume) {
    const done = [`an earlier run rebased and pushed the branches and unstacked the stack, so it goes on from there`];
    return finish(gh, git, checked.resume, done, 1, statusOf);
  }
  const { state, start, bottomPr, linkOnly } = checked;
  const branches = state.branches.map((b) => b.branch);
  const done: string[] = [];

  if (await alreadyMoved(git, state, base)) {
    done.push(`the branches were already on ${base}, so steps 2 to 4 were skipped`);
  } else {
    const records: Record_[] = [];
    try {
      await rebase(git, state, base, records);
      await must(git, ["checkout", "-q", start]);
      await pushAll(git, state, start);
    } catch (error) {
      if (error instanceof PushStopped) throw error;
      throw await putBackAfter(git, records, start, error);
    }
    done.push(`rebased ${branches.join(", ")} onto ${base} with the same changes`, "pushed every branch with a lease");
  }

  const pushed = await statusOf(gh, git);
  if (pushed === NO_STACK) throw new Error(`after the push, stack status says "${NO_STACK}". Done: ${done.join("; ")}.`);
  const missed = pushed.branches.filter((b) => !b.pushed).map((b) => b.branch);
  if (missed.length > 0) {
    throw new Error(
      `${missed.join(", ")} ${missed.length === 1 ? "is" : "are"} not pushed after the move; nothing was put back. ` +
        `Done: ${done.join("; ")}. Stack status:\n${json(pushed)}`,
    );
  }

  if (linkOnly) done.push(`the stack was already tracked on ${base} and PR #${bottomPr} already on it, so only the link runs again`);
  return finish(gh, git, { base, bottomPr, branches }, done, linkOnly ? 3 : 0, statusOf);
}

export const tool: Tool = {
  name: "stack_move",
  description:
    "Moves the current stack onto `base`, the branch the stack's base has merged into (read " +
    "from the old base's merged PR, so a squash merge counts). Rebases every branch bottom up, " +
    "refuses and puts every branch back when a rebase conflicts or would change a branch's " +
    "changes against the branch below, pushes all branches atomically with a lease, then " +
    "unstacks, tracks the stack again, sets the bottom PR's base and links the stack on GitHub. " +
    "Refuses, changing nothing, a worktree that is not clean, \"no stack yet\", a branch that is " +
    "not pushed and a base that has not merged. Call it from a branch of the stack once " +
    "stack_status shows every branch pushed. Answers with stack status and every PR's base.",
  inputSchema: {
    type: "object",
    properties: { base: { type: "string", description: "The branch the stack's base merged into." } },
    required: ["base"],
    additionalProperties: false,
  },
  handler: ({ gh, git }, input) => move(gh, git, text(input, "base")),
  beforeRetry:
    "call stack_status to see where the branches are; stack_move called again skips the rebase " +
    "and push when the branches are already on the new base",
};
