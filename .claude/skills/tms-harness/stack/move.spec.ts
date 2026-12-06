import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { scratch, type Scratch } from "./scratch.ts";
import { STOPPED, STOPPED_EXIT, type Gh, type Git } from "../shared.ts";
import { NO_STACK } from "./status.ts";
import { move } from "./move.ts";

let s: Scratch;
afterEach(() => s?.remove());

const BRANCHES = ["x", "y"];
const PRS: Record<string, number> = { x: 11, y: 12 };

/** Writes `text` to `file` in the working clone and commits it. */
async function commitFile(file: string, text: string, what = file) {
  await Bun.write(join(s.dir, file), text);
  await s.sh("add", file);
  await s.sh("commit", "-q", "-m", what);
}

/**
 * A stack of x and y on feat/a, each with a file of its own, pushed; then
 * feat/a merged into main by squash, so main holds its changes under a new
 * id. Ends on y.
 */
async function mergedBase() {
  s = await scratch();
  await s.sh("checkout", "-q", "-b", "feat/a", "main");
  await commitFile("a.txt", "a\n");
  await s.sh("push", "-q", "origin", "feat/a");
  await s.sh("checkout", "-q", "-b", "x", "feat/a");
  await commitFile("x.txt", "x\n");
  await s.sh("push", "-q", "origin", "x");
  await s.sh("checkout", "-q", "-b", "y", "x");
  await commitFile("y.txt", "y\n");
  await s.sh("push", "-q", "origin", "y");
  await s.sh("checkout", "-q", "main");
  await s.sh("merge", "-q", "--squash", "feat/a");
  await s.sh("commit", "-q", "-m", "feat/a, squashed");
  await s.sh("push", "-q", "origin", "main");
  await s.sh("checkout", "-q", "y");
}

/**
 * A fake gh that plays GitHub and gh stack for a stack of x and y on
 * feat/a: it tracks the stack locally until unstacked and again after init,
 * refuses a PR's base change while the stack is on GitHub, and answers the
 * merged PRs of feat/a with `merged`. A command in `failing` fails once.
 * Records every call; anything else fails the test.
 */
function fakeGh(opts: { merged?: boolean; failing?: string[]; onPrList?: () => Promise<void> } = {}) {
  const state = {
    tracked: true,
    onGitHub: true,
    trunk: "feat/a",
    prBase: { 11: "feat/a", 12: "x" } as Record<number, string>,
  };
  const failing = new Set(opts.failing ?? []);
  const calls: string[][] = [];
  const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
  const gh: Gh = async (args) => {
    calls.push(args);
    const key = args.join(" ");
    if (failing.has(key)) {
      failing.delete(key);
      return { exitCode: 1, stdout: "", stderr: `${key} failed` };
    }
    if (key === "stack view --json") {
      if (!state.tracked) return { exitCode: 2, stdout: "", stderr: 'current branch "y" is not part of a stack' };
      return ok(JSON.stringify({
        trunk: state.trunk,
        branches: BRANCHES.map((name) => ({ name, pr: { number: PRS[name] } })),
      }));
    }
    if (key === "pr list --head feat/a --base main --state merged --json number,headRefOid") {
      await opts.onPrList?.();
      return ok(opts.merged === false ? "[]" : '[{"number":9}]');
    }
    if (key === "stack unstack") {
      state.tracked = false;
      state.onGitHub = false;
      return ok();
    }
    if (key === "stack init --base main x y") {
      state.tracked = true;
      state.trunk = "main";
      return ok();
    }
    const view = key.match(/^pr view (\d+) --json baseRefName --jq \.baseRefName$/);
    if (view) return ok(`${state.prBase[Number(view[1])]}\n`);
    const edit = key.match(/^pr edit (\d+) --base (\S+)$/);
    if (edit) {
      if (state.onGitHub) {
        return { exitCode: 1, stdout: "", stderr: "Cannot change the base branch because the pull request is part of a stack." };
      }
      state.prBase[Number(edit[1])] = edit[2]!;
      return ok();
    }
    if (key === "stack link --base main x y") {
      state.onGitHub = true;
      return ok();
    }
    if (key === "stack submit --auto") return ok();
    throw new Error(`unexpected gh ${key}`);
  };
  /** The calls that change something or ask GitHub, without the reads of the stack and the PRs' bases. */
  const actions = () =>
    calls.map((c) => c.join(" ")).filter((c) => c !== "stack view --json" && !c.startsWith("pr view"));
  return { gh, calls, actions, state };
}

const heads = async () => ({
  x: await s.sh("rev-parse", "x"),
  y: await s.sh("rev-parse", "y"),
  originX: (await s.sh("ls-remote", "origin", "refs/heads/x")).split("\t")[0],
  originY: (await s.sh("ls-remote", "origin", "refs/heads/y")).split("\t")[0],
});

/** The files a branch changes against `parent`. */
const changed = (parent: string, branch: string) => s.sh("diff", "--name-only", parent, branch);

const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: Error) => e,
  );

describe("stack move", () => {
  test("a stack is moved onto the branch its base merged into", async () => {
    await mergedBase();
    const before = { x: await changed("feat/a", "x"), y: await changed("x", "y") };
    const { gh, actions } = fakeGh();

    const out = await move(gh, s.git, "main");

    // Rebased bottom up: x onto origin/main, y onto x, with the same changes.
    expect(await s.sh("rev-parse", "x^")).toBe(await s.sh("rev-parse", "origin/main"));
    expect(await s.sh("rev-parse", "y^")).toBe(await s.sh("rev-parse", "x"));
    expect({ x: await changed("origin/main", "x"), y: await changed("x", "y") }).toEqual(before);
    // Every head equals its remote.
    const after = await heads();
    expect(after.originX).toBe(after.x);
    expect(after.originY).toBe(after.y);
    expect(out.branches.map((b) => [b.branch, b.parent, b.needsRestack, b.pushed])).toEqual([
      ["x", "origin/main", false, true],
      ["y", "x", false, true],
    ]);
    // gh is asked to unstack, track the stack again, set the bottom PR's base, link and record it.
    expect(actions()).toEqual([
      "pr list --head feat/a --base main --state merged --json number,headRefOid",
      "stack unstack",
      "stack init --base main x y",
      "pr edit 11 --base main",
      "stack link --base main x y",
      "stack submit --auto",
    ]);
    expect(out.base).toBe("main");
    expect(out.prs).toEqual([
      { branch: "x", pr: 11, base: "main" },
      { branch: "y", pr: 12, base: "x" },
    ]);
    expect(out.moved).toContain("rebased x, y onto main with the same changes");
    expect(await s.sh("symbolic-ref", "--short", "HEAD")).toBe("y");
    expect(await s.sh("status", "--porcelain")).toBe("");
    expect((await s.git(["config", "--get", "harness.stackmove.pending"])).exitCode).toBe(1);
  });

  test("a rebase that conflicts is refused: every branch is at its old head, nothing is pushed, x is named", async () => {
    await mergedBase();
    await s.sh("checkout", "-q", "main");
    await commitFile("x.txt", "something else\n", "main changes x.txt");
    await s.sh("push", "-q", "origin", "main");
    await s.sh("checkout", "-q", "y");
    const before = await heads();
    const { gh, actions } = fakeGh();

    const error = await failure(move(gh, s.git, "main"));

    expect(error?.message).toStartWith("x conflicts when rebased onto origin/main, so every branch is back at its old head and nothing was pushed");
    expect(await heads()).toEqual(before);
    expect(actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
    expect(await s.sh("symbolic-ref", "--short", "HEAD")).toBe("y");
    expect(await s.sh("status", "--porcelain")).toBe("");
  });

  test("a rebase that would change a branch's changes is refused, and the branch is named", async () => {
    await mergedBase();
    // main already holds y's change, so the rebase drops y's commit and y would change nothing.
    await s.sh("checkout", "-q", "main");
    await commitFile("y.txt", "y\n", "y's change, on main already");
    await s.sh("push", "-q", "origin", "main");
    await s.sh("checkout", "-q", "y");
    const before = await heads();
    const { gh, actions } = fakeGh();

    const error = await failure(move(gh, s.git, "main"));

    expect(error?.message).toStartWith("y's changes against the branch below would differ after the move");
    expect(error?.message).toContain("so every branch is back at its old head and nothing was pushed");
    expect(await heads()).toEqual(before);
    expect(actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
    expect(await s.sh("symbolic-ref", "--short", "HEAD")).toBe("y");
  });

  test("a push refused by its lease puts every branch back, and pushes none of them", async () => {
    await mergedBase();
    const before = await heads();
    // origin's y moves after the check has read it.
    const { gh, actions } = fakeGh({
      onPrList: async () => void (await s.sh("push", "-q", "--force", "origin", "x:refs/heads/y")),
    });

    const error = await failure(move(gh, s.git, "main"));

    expect(error?.message).toStartWith("the push was refused, so every branch is back at its old head and nothing was pushed");
    const after = await heads();
    expect({ x: after.x, y: after.y, originX: after.originX }).toEqual({ x: before.x, y: before.y, originX: before.originX });
    expect(actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("a push that was stopped before it ended leaves the rebased branches, and says how to go on", async () => {
    await mergedBase();
    const before = await heads();
    // The engine stopped the push after origin took it: the runner answers STOPPED_EXIT.
    const stopped: Git = async (args) => {
      if (args[0] !== "push") return s.git(args);
      await s.git(args);
      return { exitCode: STOPPED_EXIT, stdout: "", stderr: `git push -q ${STOPPED}: timed out` };
    };
    const { gh, actions } = fakeGh();

    const error = await failure(move(gh, stopped, "main"));

    expect(error?.message).toStartWith("the push of the rebased branches was stopped before it ended, so origin may have taken it, and the branches were not put back");
    expect(error?.message).toContain("call stack_move again to go on");
    expect(error?.message).toContain(
      `put them back at their old heads with \`git checkout -q --detach\`, \`git update-ref refs/heads/x ${before.x}\`, ` +
        `\`git update-ref refs/heads/y ${before.y}\`, \`git checkout -q -f y\`, then call stack_move again`,
    );
    // Not put back: the local heads are the rebased ones origin took.
    const after = await heads();
    expect(after.x).not.toBe(before.x);
    expect(after.originX).toBe(after.x);
    expect(after.originY).toBe(after.y);
    expect(actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("a rebase that was stopped is not called a conflict, and every branch is put back", async () => {
    await mergedBase();
    const before = await heads();
    const stopped: Git = async (args) =>
      args[0] === "rebase" && args[1] === "-q"
        ? { exitCode: STOPPED_EXIT, stdout: "", stderr: `git rebase -q ${STOPPED}: timed out` }
        : s.git(args);
    const { gh, actions } = fakeGh();

    const error = await failure(move(gh, stopped, "main"));

    expect(error?.message).toBe(
      "the rebase of x was stopped before it ended, so every branch is back at its old head and nothing was pushed; " +
        "call stack_move again: git rebase -q was stopped: timed out",
    );
    expect(await heads()).toEqual(before);
    expect(await s.sh("symbolic-ref", "--short", "HEAD")).toBe("y");
    expect(actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("a base that has not merged is refused, changing nothing", async () => {
    await mergedBase();
    const before = await heads();
    const { gh, actions } = fakeGh({ merged: false });

    await expect(move(gh, s.git, "main")).rejects.toThrow(
      "feat/a has not merged into main: there is no merged PR from feat/a into main, so nothing was moved",
    );
    expect(await heads()).toEqual(before);
    expect(actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("a worktree that is not clean is refused before anything is asked", async () => {
    await mergedBase();
    await Bun.write(join(s.dir, "loose.txt"), "loose\n");
    const { gh, calls } = fakeGh();

    await expect(move(gh, s.git, "main")).rejects.toThrow("the worktree is not clean, so nothing was moved");
    expect(calls).toEqual([]);
  });

  test("no stack yet is refused", async () => {
    await mergedBase();
    const { gh, state } = fakeGh();
    state.tracked = false;

    await expect(move(gh, s.git, "main")).rejects.toThrow(`${NO_STACK}: there is no stack to move, so nothing was moved`);
  });

  test("a branch that is not pushed is refused, and named", async () => {
    await mergedBase();
    await commitFile("y2.txt", "more\n");
    const { gh, actions } = fakeGh();

    await expect(move(gh, s.git, "main")).rejects.toThrow("y is not pushed, so nothing was moved: call stack_push, then call stack_move again");
    expect(actions()).toEqual([]);
  });

  test("a step on GitHub that fails names what is done and what is left, and a second run goes on from there", async () => {
    await mergedBase();
    const { gh, actions } = fakeGh({ failing: ["stack link --base main x y"] });

    const error = await failure(move(gh, s.git, "main"));

    expect(error?.message).toStartWith("gh stack link --base main x y: stack link --base main x y failed\nDone: ");
    expect(error?.message).toContain("pushed every branch with a lease; unstacked the stack; tracked the stack on main again; set the base of PR #11 to main.");
    expect(error?.message).toContain("Left, in this order: gh stack link --base main x y; gh stack submit --auto. Call stack_move again to go on from here.");
    const moved = await heads();
    expect(moved.originX).toBe(moved.x);

    const again = await move(gh, s.git, "main");

    expect(again.moved).toStartWith("the branches were already on main, so steps 2 to 4 were skipped; the stack was already tracked on main and PR #11 already on it, so only the link runs again");
    expect(await heads()).toEqual(moved);
    expect(actions().slice(-2)).toEqual(["stack link --base main x y", "stack submit --auto"]);
    expect(actions().filter((a) => a === "stack unstack")).toHaveLength(1);
    expect(again.prs.map((p) => p.base)).toEqual(["main", "x"]);
  });
  test("a resume after the base change failed runs every step on GitHub again, the rebase skipped", async () => {
    await mergedBase();
    const { gh, actions } = fakeGh({ failing: ["pr edit 11 --base main"] });

    const error = await failure(move(gh, s.git, "main"));
    expect(error?.message).toContain("Left, in this order: gh pr edit 11 --base main; gh stack link --base main x y; gh stack submit --auto.");
    const moved = await heads();

    const again = await move(gh, s.git, "main");

    expect(again.moved).toStartWith("the branches were already on main, so steps 2 to 4 were skipped; unstacked the stack");
    expect(await heads()).toEqual(moved);
    expect(actions().slice(-5)).toEqual([
      "stack unstack",
      "stack init --base main x y",
      "pr edit 11 --base main",
      "stack link --base main x y",
      "stack submit --auto",
    ]);
  });

  test("an old base deleted from origin is refused with the command that puts it back", async () => {
    await mergedBase();
    const head = await s.sh("rev-parse", "feat/a");
    await s.sh("push", "-q", "origin", "--delete", "feat/a");
    const before = await heads();
    const { gh } = fakeGh();
    const answerHead: Gh = async (args) => {
      const out = await gh(args);
      if (args[0] === "pr" && args[1] === "list") return { ...out, stdout: `[{"number":9,"headRefOid":"${head}"}]` };
      return out;
    };

    await expect(move(answerHead, s.git, "main")).rejects.toThrow(
      `feat/a merged into main in PR #9 and is no longer on origin, so stack status cannot read the stack and nothing was moved. ` +
        `Put it back at the PR's head with \`git push origin ${head}:refs/heads/feat/a\` and call stack_move again.`,
    );
    expect(await heads()).toEqual(before);
  });

  test("a git failure in the middle of the rebase puts back the branches already rebased", async () => {
    await mergedBase();
    const before = await heads();
    let patchIds = 0;
    // The third patch id is y's before its rebase, once x is rebased.
    const failing: Git = async (args) => {
      if (args.includes("harness-patch-id") && ++patchIds === 3) return { exitCode: 128, stdout: "", stderr: "fatal: no sh" };
      return s.git(args);
    };
    const { gh, actions } = fakeGh();

    const error = await failure(move(gh, failing, "main"));

    expect(error?.message).toContain("fatal: no sh");
    expect(await heads()).toEqual(before);
    expect(await s.sh("symbolic-ref", "--short", "HEAD")).toBe("y");
    expect(actions()).toEqual(["pr list --head feat/a --base main --state merged --json number,headRefOid"]);
  });

  test("a bottom branch that took the new base in by a merge is rebased, not taken as moved", async () => {
    await mergedBase();
    await s.sh("checkout", "-q", "x");
    await s.sh("merge", "-q", "--no-edit", "origin/main");
    await s.sh("push", "-q", "origin", "x");
    await s.sh("checkout", "-q", "y");
    await s.sh("rebase", "-q", "x");
    await s.sh("push", "-q", "--force", "origin", "y");
    const { gh } = fakeGh();

    const out = await move(gh, s.git, "main");

    expect(out.moved).toStartWith("rebased x, y onto main");
    expect(await s.sh("rev-list", "--merges", "origin/main..y")).toBe("");
    expect(await changed("origin/main", "x")).toBe("x.txt");
  });
  test("a run that stopped between unstack and init goes on from init when run again", async () => {
    await mergedBase();
    const { gh, actions, state } = fakeGh({ failing: ["stack init --base main x y"] });

    const error = await failure(move(gh, s.git, "main"));
    expect(error?.message).toContain("Done: rebased x, y onto main with the same changes; pushed every branch with a lease; unstacked the stack.");
    expect(error?.message).toContain("Left, in this order: gh stack init --base main x y; gh pr edit 11 --base main; gh stack link --base main x y; gh stack submit --auto. Call stack_move again to go on from here.");
    expect(state.tracked).toBe(false);
    const moved = await heads();

    const again = await move(gh, s.git, "main");

    expect(again.moved).toStartWith("an earlier run rebased and pushed the branches and unstacked the stack, so it goes on from there; tracked the stack on main again");
    expect(await heads()).toEqual(moved);
    expect(actions().filter((a) => a === "stack unstack")).toHaveLength(1);
    expect(actions().slice(-4)).toEqual([
      "stack init --base main x y",
      "pr edit 11 --base main",
      "stack link --base main x y",
      "stack submit --auto",
    ]);
    expect(again.prs.map((p) => p.base)).toEqual(["main", "x"]);
    expect((await s.git(["config", "--get", "harness.stackmove.pending"])).exitCode).toBe(1);
  });

  test("a recorded move for another base does not take a stack that is in no stack", async () => {
    await mergedBase();
    await s.sh("config", "harness.stackmove.pending", "dev 11 x y");
    const { gh, state } = fakeGh();
    state.tracked = false;

    await expect(move(gh, s.git, "main")).rejects.toThrow(`${NO_STACK}: there is no stack to move`);
  });
});
