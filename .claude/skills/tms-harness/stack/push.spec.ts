import { afterEach, describe, expect, test } from "bun:test";
import { scratch, stackOf, viewJson, type Scratch } from "./scratch.ts";
import type { Gh } from "../shared.ts";
import { NO_STACK } from "./status.ts";
import { push } from "./push.ts";

let s: Scratch;
afterEach(() => s?.remove());

/**
 * A fake gh for a stack of `branches` on main: `stack view --json` answers
 * with the stack, and `stack push` pushes only the branches in `pushes` and
 * then exits with `exitCode`, as a push that is not atomic may. Records
 * every call; anything else fails the test.
 */
function fakeGh(branches: string[] | null, pushes: string[], exitCode = 0, stderr = "") {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    const key = args.join(" ");
    if (key === "stack view --json") {
      if (!branches) return { exitCode: 2, stdout: "", stderr: 'current branch "main" is not part of a stack' };
      return { exitCode: 0, stdout: viewJson("main", branches), stderr: "" };
    }
    if (key === "stack push") {
      for (const b of pushes) await s.sh("push", "-q", "--force", "origin", b);
      return { exitCode, stdout: "", stderr };
    }
    throw new Error(`unexpected gh ${key}`);
  };
  return { gh, calls };
}

/** A stack of a and b on main, pushed, then each one commit ahead of its remote. */
async function ahead() {
  s = await scratch();
  await stackOf(s, "a", "b");
  // origin's a is one commit behind; b gets one commit on top.
  await s.sh("push", "-q", "--force", "origin", "main:refs/heads/a");
  await s.commit("b, ahead");
}

const remote = async (branch: string) => (await s.sh("ls-remote", "origin", `refs/heads/${branch}`)).split("\t")[0];

describe("stack push", () => {
  test("a push that is checked: both branches are pushed, and it says so", async () => {
    await ahead();
    const { gh, calls } = fakeGh(["a", "b"], ["a", "b"]);

    const out = await push(gh, s.git);

    expect(calls.filter((c) => c[1] !== "view")).toEqual([["stack", "push"]]);
    expect(out.checked).toBe("every branch is pushed");
    expect(out.base).toBe("main");
    expect(out.branches.map((b) => [b.branch, b.pushed])).toEqual([
      ["a", true],
      ["b", true],
    ]);
    for (const b of out.branches) {
      expect(b.local).toBe(await s.sh("rev-parse", b.branch));
      expect(b.remote).toBe(await remote(b.branch));
    }
  });

  test("a push that missed a branch: gh reports success, but the top branch is named as not pushed", async () => {
    await ahead();
    const { gh } = fakeGh(["a", "b"], ["a"]);

    const error = await push(gh, s.git).then(
      () => null,
      (e: Error) => e,
    );

    expect(error).not.toBeNull();
    expect(error!.message).toStartWith(
      "b is not pushed (b is ahead of origin), though gh stack push reported success. Look at why, then call stack_push again. Stack status:\n",
    );
    const state = JSON.parse(error!.message.slice(error!.message.indexOf("{")));
    expect(state.branches.map((b: { branch: string; pushed: boolean }) => [b.branch, b.pushed])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(await remote("a")).toBe(await s.sh("rev-parse", "a"));
    expect(await remote("b")).not.toBe(await s.sh("rev-parse", "b"));
  });

  test("nothing to push: with no stack yet it refuses, and gh stack push is never run", async () => {
    s = await scratch();
    const { gh, calls } = fakeGh(null, []);

    await expect(push(gh, s.git)).rejects.toThrow(`${NO_STACK}: there is no stack to push, so nothing was pushed`);
    expect(calls).toEqual([["stack", "view", "--json"]]);
  });

  test("a push that gh says failed names gh's message with the branches it left", async () => {
    await ahead();
    const { gh } = fakeGh(["a", "b"], ["a"], 1, "! [rejected] b (stale info)");

    await expect(push(gh, s.git)).rejects.toThrow(
      "b is not pushed (b is ahead of origin); gh stack push failed: ! [rejected] b (stale info). Look at why, then call stack_push again. Stack status:",
    );
  });

  test("a push that gh says failed, with every branch pushed after all, passes and says what gh said", async () => {
    await ahead();
    const { gh } = fakeGh(["a", "b"], ["a", "b"], 1, "could not link PRs");

    const out = await push(gh, s.git);

    expect(out.checked).toBe("every branch is pushed, though gh stack push failed: could not link PRs");
    expect(out.branches.every((b) => b.pushed)).toBe(true);
  });

  test("origin ahead of a branch below the top: it refuses, names it, and gh stack push is never run", async () => {
    s = await scratch();
    await stackOf(s, "a", "b");
    await s.sh("push", "-q", "origin", "main:refs/heads/a", "--force");
    await s.sh("checkout", "-q", "a");
    await s.commit("a, on origin only");
    await s.sh("push", "-q", "origin", "a");
    const onOrigin = await s.sh("rev-parse", "a");
    await s.sh("reset", "-q", "--hard", "HEAD~1");
    await s.sh("checkout", "-q", "b");
    const { gh, calls } = fakeGh(["a", "b"], ["a", "b"]);

    await expect(push(gh, s.git)).rejects.toThrow(
      "origin is ahead of a, so nothing was pushed: a push would discard the commits on origin.",
    );
    expect(calls.filter((c) => c[1] !== "view")).toEqual([]);
    expect(await remote("a")).toBe(onOrigin);
  });

  test("a branch restacked apart from origin is pushed, and one that missed is named as apart", async () => {
    await ahead();
    await s.sh("push", "-q", "--force", "origin", "a", "b");
    await s.sh("checkout", "-q", "b");
    await s.sh("commit", "-q", "--amend", "--allow-empty", "-m", "b, restacked");
    const { gh: pushesB } = fakeGh(["a", "b"], ["b"]);

    expect((await push(pushesB, s.git)).checked).toBe("every branch is pushed");

    await s.sh("commit", "-q", "--amend", "--allow-empty", "-m", "b, restacked again");
    const { gh: missesB } = fakeGh(["a", "b"], []);
    await expect(push(missesB, s.git)).rejects.toThrow(
      "b is not pushed (b and origin have each commits the other has not), though gh stack push reported success",
    );
  });

  test("it does not restack: a branch that needs one is pushed as it is and shows as needing one", async () => {
    s = await scratch();
    await stackOf(s, "a", "b");
    await s.sh("checkout", "-q", "a");
    await s.commit("a, amended below b");
    await s.sh("checkout", "-q", "b");
    const bBefore = await s.sh("rev-parse", "b");
    const { gh, calls } = fakeGh(["a", "b"], ["a"]);

    const out = await push(gh, s.git);

    expect(calls.filter((c) => c[1] !== "view")).toEqual([["stack", "push"]]);
    expect(out.branches.map((b) => [b.branch, b.needsRestack, b.pushed])).toEqual([
      ["a", false, true],
      ["b", true, true],
    ]);
    expect(await s.sh("rev-parse", "b")).toBe(bBefore);
  });
});
