import { afterEach, describe, expect, test } from "bun:test";
import { fakeStackGh, realGit, scratch, stackOf, viewJson, type Scratch } from "./scratch.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_STACK, status } from "./status.ts";

let s: Scratch;
afterEach(() => s?.remove());

const head = (branch: string) => s.sh("rev-parse", branch);

describe("stack status", () => {
  test("lists every branch bottom up, with whether it needs a restack and whether it is pushed", async () => {
    s = await scratch();
    await stackOf(s, "a", "b", "c");
    await s.moveBase();
    await s.commit("c, not pushed");
    const { gh, calls } = fakeStackGh({ exitCode: 0, stdout: viewJson("main", ["a", "b", "c"]) });

    const out = await status(gh, s.git);

    expect(calls).toEqual([["stack", "view", "--json"]]);
    const remoteC = (await s.sh("ls-remote", "origin", "refs/heads/c")).split("\t")[0];
    expect(out).toEqual({
      base: "main",
      branches: [
        { branch: "a", parent: "origin/main", needsRestack: true, local: await head("a"), remote: await head("a"), pushed: true },
        { branch: "b", parent: "a", needsRestack: false, local: await head("b"), remote: await head("b"), pushed: true },
        { branch: "c", parent: "b", needsRestack: false, local: await head("c"), remote: remoteC, pushed: false },
      ],
    });
    expect(remoteC).not.toBe(await head("c"));
  });

  test("a branch higher up that does not contain the one below needs a restack", async () => {
    s = await scratch();
    await stackOf(s, "a", "b");
    await s.sh("checkout", "-q", "a");
    await s.commit("a, amended below b");
    await s.sh("checkout", "-q", "b");
    const { gh } = fakeStackGh({ exitCode: 0, stdout: viewJson("main", ["a", "b"]) });

    const out = await status(gh, s.git);

    if (out === NO_STACK) throw new Error("expected a stack");
    expect(out.branches.map((b) => [b.branch, b.needsRestack])).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });

  test("a branch that was never pushed has no remote head and is not pushed", async () => {
    s = await scratch();
    await stackOf(s, "a", "b");
    await s.sh("checkout", "-q", "-b", "c", "b");
    await s.commit("c, never pushed");
    const { gh } = fakeStackGh({ exitCode: 0, stdout: viewJson("main", ["a", "b", "c"]) });

    const out = await status(gh, s.git);

    if (out === NO_STACK) throw new Error("expected a stack");
    expect(out.branches[2]).toEqual({
      branch: "c",
      parent: "b",
      needsRestack: false,
      local: await head("c"),
      remote: null,
      pushed: false,
    });
    expect(out.branches.slice(0, 2).map((b) => b.pushed)).toEqual([true, true]);
  });

  test("a detached HEAD is no stack yet, and gh is not asked", async () => {
    s = await scratch();
    await stackOf(s, "a");
    await s.sh("checkout", "-q", "--detach");
    const { gh, calls } = fakeStackGh({ exitCode: 2, stderr: "failed to get current branch: git: not on any branch" });

    expect(await status(gh, s.git)).toBe(NO_STACK);
    expect(calls).toEqual([]);
  });

  test("a branch in no stack is no stack yet", async () => {
    s = await scratch();
    await s.sh("checkout", "-q", "-b", "loose");
    const { gh, calls } = fakeStackGh({
      exitCode: 2,
      stderr: '\u2717 current branch "loose" is not part of a stack\nCheckout an existing stack using `gh stack checkout`\n',
    });

    expect(await status(gh, s.git)).toBe(NO_STACK);
    expect(calls).toEqual([["stack", "view", "--json"]]);
  });

  test("any other failure of gh stack view is an error, with what gh said", async () => {
    s = await scratch();
    const { gh } = fakeStackGh({ exitCode: 1, stderr: "gh: stack is not a gh command" });

    await expect(status(gh, s.git)).rejects.toThrow("gh stack view: gh: stack is not a gh command");
  });

  test("a base that cannot be fetched is an error, not a stale answer", async () => {
    s = await scratch();
    await stackOf(s, "a");
    const { gh } = fakeStackGh({ exitCode: 0, stdout: viewJson("nowhere", ["a"]) });

    await expect(status(gh, s.git)).rejects.toThrow("git fetch -q origin +refs/heads/nowhere:refs/remotes/origin/nowhere");
  });

  test("a tag named like a branch is not read in its place", async () => {
    s = await scratch();
    await stackOf(s, "a", "b");
    await s.sh("tag", "a", "main");
    await s.sh("checkout", "-q", "a");
    await s.commit("a, amended below b");
    await s.sh("checkout", "-q", "b");
    const { gh } = fakeStackGh({ exitCode: 0, stdout: viewJson("main", ["a", "b"]) });

    const out = await status(gh, s.git);

    if (out === NO_STACK) throw new Error("expected a stack");
    expect(out.branches.map((b) => b.needsRestack)).toEqual([false, true]);
  });

  test("a single-branch clone still sees the base that moved", async () => {
    s = await scratch();
    await stackOf(s, "a");
    await s.sh("config", "remote.origin.fetch", "+refs/heads/a:refs/remotes/origin/a");
    await s.moveBase();
    const { gh } = fakeStackGh({ exitCode: 0, stdout: viewJson("main", ["a"]) });

    const out = await status(gh, s.git);

    if (out === NO_STACK) throw new Error("expected a stack");
    expect(out.branches[0]!.needsRestack).toBe(true);
  });

  test("a branch of the stack with no local branch is named", async () => {
    s = await scratch();
    await stackOf(s, "a");
    const { gh } = fakeStackGh({ exitCode: 0, stdout: viewJson("main", ["gone", "a"]) });

    await expect(status(gh, s.git)).rejects.toThrow("the stack names gone, but there is no local branch gone");
  });

  test("outside a repository it is git's error, not no stack yet, and gh is not asked", async () => {
    const empty = mkdtempSync(join(tmpdir(), "no-repo-"));
    try {
      const { gh, calls } = fakeStackGh({ exitCode: 0, stdout: viewJson("main", ["a"]) });

      await expect(status(gh, realGit(empty))).rejects.toThrow("git symbolic-ref -q HEAD: fatal: not a git repository");
      expect(calls).toEqual([]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
