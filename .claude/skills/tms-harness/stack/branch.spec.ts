// stack_branch_create with gh injected and stack status stood in for: the order of
// the calls, the checks after them, and every refusal. git is real, in a
// scratch repository, so "the branch exists" and the checkout are git's.
import { afterEach, describe, expect, test } from "bun:test";
import type { Gh, Ran } from "../shared.ts";
import { sceneBranch } from "./branch.ts";
import { scratch, stackOf, type Scratch } from "./scratch.ts";
import { NO_STACK, type BranchState, type StackState } from "./status.ts";

let s: Scratch;
afterEach(() => s?.remove());

const ok = (stdout = ""): Ran => ({ exitCode: 0, stdout, stderr: "" });

/**
 * A fake gh that records every call. `issue develop --list` names `listed`;
 * anything in `fail` fails with its message; every other call succeeds.
 */
function fakeGh(listed: string[], fail: Record<string, string> = {}) {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    const key = args.join(" ");
    for (const [start, err] of Object.entries(fail)) {
      if (key.startsWith(start)) return { exitCode: 1, stdout: "", stderr: err };
    }
    if (key.startsWith("issue develop --list")) {
      return ok(listed.map((b) => `${b}\thttps://github.test/tree/${b}`).join("\n") + "\n");
    }
    return ok();
  };
  return { gh, calls };
}

/** A stand-in for stack status that answers each call with the next state. */
function statuses(...states: (StackState | typeof NO_STACK)[]) {
  let calls = 0;
  const statusOf = async () => {
    const state = states[Math.min(calls, states.length - 1)]!;
    calls++;
    return state;
  };
  return { statusOf, calls: () => calls };
}

const at = (branch: string, parent: string, over: Partial<BranchState> = {}): BranchState => ({
  branch,
  parent,
  needsRestack: false,
  local: "1111111",
  remote: "1111111",
  pushed: true,
  ...over,
});

const ONE = { base: "dev", branches: [at("feat/10-first", "origin/dev")] };
const TWO = { base: "dev", branches: [at("feat/10-first", "origin/dev"), at("feat/11-second", "feat/10-first")] };

describe("stack_branch_create: a later scene's branch goes on top of the stack", () => {
  test("gh issue develop creates it from the issue on the top branch, and gh stack add adds it", async () => {
    s = await scratch();
    await stackOf(s, "feat/10-first");
    await s.sh("checkout", "-q", "main");
    const { gh, calls } = fakeGh(["feat/11-second"]);
    const st = statuses(ONE, TWO);

    const out = await sceneBranch(gh, s.git, { scene: 11, name: "feat/11-second" }, st.statusOf);

    expect(await s.sh("branch", "--show-current")).toBe("feat/10-first");
    expect(calls).toEqual([
      ["issue", "develop", "11", "--name", "feat/11-second", "--base", "feat/10-first"],
      ["stack", "add", "feat/11-second"],
      ["issue", "develop", "--list", "11"],
    ]);
    expect(st.calls()).toBe(2);
    expect(out.placed).toBe("feat/11-second is in the stack");
    expect(out.branches.map((b) => [b.branch, b.parent])).toEqual([
      ["feat/10-first", "origin/dev"],
      ["feat/11-second", "feat/10-first"],
    ]);
  });

  test("a branch that ends up anywhere but on top of the old top is reported, and nothing is deleted", async () => {
    s = await scratch();
    await stackOf(s, "feat/10-first");
    const { gh, calls } = fakeGh(["feat/11-second"]);
    const st = statuses(ONE, ONE);

    await expect(sceneBranch(gh, s.git, { scene: 11, name: "feat/11-second" }, st.statusOf)).rejects.toThrow(
      "feat/11-second was created, but the top branch is feat/10-first, not feat/11-second. Nothing was deleted, so do not call stack_branch_create again",
    );
    expect(calls.some((c) => c.includes("delete") || c.includes("unstack"))).toBe(false);
  });

  test("a branch on the wrong parent, or not named by the issue, is reported with each check that failed", async () => {
    s = await scratch();
    await stackOf(s, "feat/10-first");
    const wrong = { base: "dev", branches: [at("feat/10-first", "origin/dev"), at("feat/11-second", "origin/dev")] };
    const { gh } = fakeGh([]);

    await expect(
      sceneBranch(gh, s.git, { scene: 11, name: "feat/11-second" }, statuses(ONE, wrong).statusOf),
    ).rejects.toThrow("but feat/11-second sits on origin/dev, not on feat/10-first; #11 does not name feat/11-second");
  });

  test("a failed gh stack add says what was already done", async () => {
    s = await scratch();
    await stackOf(s, "feat/10-first");
    const { gh, calls } = fakeGh([], { "stack add": "boom" });

    await expect(
      sceneBranch(gh, s.git, { scene: 11, name: "feat/11-second" }, statuses(ONE).statusOf),
    ).rejects.toThrow(
      "gh stack add feat/11-second: boom. feat/11-second was created on origin from #11 on feat/10-first, but is not in the stack",
    );
    expect(calls.length).toBe(2);
  });

  test("a failed gh issue develop leaves the worktree on the branch it was on", async () => {
    s = await scratch();
    await stackOf(s, "feat/10-first");
    await s.sh("checkout", "-q", "main");
    const { gh, calls } = fakeGh([], { "issue develop 11": "no permission" });

    await expect(
      sceneBranch(gh, s.git, { scene: 11, name: "feat/11-second" }, statuses(ONE).statusOf),
    ).rejects.toThrow("gh issue develop 11 --name feat/11-second --base feat/10-first: no permission");
    expect(calls.length).toBe(1);
    expect(await s.sh("branch", "--show-current")).toBe("main");
  });
});

describe("stack_branch_create: the first scene's branch starts the stack", () => {
  test("gh issue develop creates and checks it out on the base, and gh stack init adopts it", async () => {
    s = await scratch();
    const { gh, calls } = fakeGh(["feat/10-first"]);
    const st = statuses(NO_STACK, ONE);

    const out = await sceneBranch(gh, s.git, { scene: 10, name: "feat/10-first", base: "dev" }, st.statusOf);

    expect(calls).toEqual([
      ["issue", "develop", "10", "--name", "feat/10-first", "--base", "dev", "--checkout"],
      ["stack", "init", "--base", "dev", "feat/10-first"],
      ["issue", "develop", "--list", "10"],
    ]);
    expect(out.placed).toBe("feat/10-first is in the stack");
    expect(out.branches).toEqual(ONE.branches);
  });

  test("still no stack after gh stack init is reported", async () => {
    s = await scratch();
    const { gh } = fakeGh(["feat/10-first"]);

    await expect(
      sceneBranch(gh, s.git, { scene: 10, name: "feat/10-first", base: "dev" }, statuses(NO_STACK).statusOf),
    ).rejects.toThrow('feat/10-first was created, but stack status says "no stack yet"');
  });

  test("a failed gh issue develop --checkout says the branch may already be on origin", async () => {
    s = await scratch();
    const { gh } = fakeGh([], { "issue develop 10": "checkout failed" });

    await expect(
      sceneBranch(gh, s.git, { scene: 10, name: "feat/10-first", base: "dev" }, statuses(NO_STACK).statusOf),
    ).rejects.toThrow(
      "checkout failed. feat/10-first may already exist on origin and be linked to #10: look with gh issue develop --list 10",
    );
  });
});

describe("stack_branch_create: a branch that cannot be placed is refused, and nothing changes", () => {
  /** Runs it and expects a refusal with `why`, no call of gh and no new branch. */
  async function refused(input: { scene: number; name: string; base?: string }, state: StackState | typeof NO_STACK, why: string) {
    const { gh, calls } = fakeGh([]);
    const before = await s.sh("for-each-ref", "--format=%(refname) %(objectname)");
    const current = await s.sh("branch", "--show-current");

    await expect(sceneBranch(gh, s.git, input, statuses(state).statusOf)).rejects.toThrow(why);

    expect(calls).toEqual([]);
    expect(await s.sh("for-each-ref", "--format=%(refname) %(objectname)")).toBe(before);
    expect(await s.sh("branch", "--show-current")).toBe(current);
  }

  test("a top branch that is not pushed", async () => {
    s = await scratch();
    await stackOf(s, "feat/10-first");
    await s.sh("checkout", "-q", "main");
    const unpushed = { base: "dev", branches: [at("feat/10-first", "origin/dev", { remote: "2222222", pushed: false })] };
    await refused(
      { scene: 11, name: "feat/11-second" },
      unpushed,
      "the top branch feat/10-first is not pushed: call stack_push, then call stack_branch_create again. Stack status:\n{",
    );
  });

  test("a branch that needs a restack", async () => {
    s = await scratch();
    const moved = { base: "dev", branches: [at("feat/10-first", "origin/dev", { needsRestack: true })] };
    await refused({ scene: 11, name: "feat/11-second" }, moved, "feat/10-first needs a restack: restack as");
  });

  test("no stack and no base", async () => {
    s = await scratch();
    await refused(
      { scene: 10, name: "feat/10-first" },
      NO_STACK,
      "no stack yet: this scene starts the stack, so give base, from the `Base branch:` line",
    );
  });

  test("a stack and a base", async () => {
    s = await scratch();
    await refused(
      { scene: 11, name: "feat/11-second", base: "dev" },
      ONE,
      "a stack on dev exists, so the branch goes on its top and takes no base",
    );
  });

  test.each([
    ["feat/12-second", "another scene's number"],
    ["feature/11-second", "a type that is not conventional"],
    ["feat/11", "no short name"],
    ["feat/11-Second_one", "a short name that is not lowercase words"],
    ["11-second", "no type"],
  ])("a name that does not match the scene: %s (%s)", async (name) => {
    s = await scratch();
    await refused({ scene: 11, name }, ONE, `"${name}" is not a branch name for scene 11`);
  });

  test("a branch that exists locally", async () => {
    s = await scratch();
    await s.sh("branch", "feat/11-second");
    await refused({ scene: 11, name: "feat/11-second" }, ONE, "the branch feat/11-second already exists locally");
  });

  test("a branch that exists on origin", async () => {
    s = await scratch();
    await s.sh("push", "-q", "origin", "main:refs/heads/feat/11-second");
    await refused({ scene: 11, name: "feat/11-second" }, ONE, "the branch feat/11-second already exists on origin");
  });

  test("git failing is an error, not a branch that does not exist", async () => {
    const { gh, calls } = fakeGh([]);
    const broken = async () => ({ exitCode: 128, stdout: "", stderr: "fatal: not a git repository" });

    await expect(
      sceneBranch(gh, broken, { scene: 11, name: "feat/11-second" }, statuses(ONE).statusOf),
    ).rejects.toThrow("git rev-parse --verify -q refs/heads/feat/11-second: fatal: not a git repository");
    expect(calls).toEqual([]);
  });

  test("an empty base", async () => {
    s = await scratch();
    await refused({ scene: 10, name: "feat/10-first", base: "" }, NO_STACK, "base is empty: give the base branch, or leave base out");
  });
});
