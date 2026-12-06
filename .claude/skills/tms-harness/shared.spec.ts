import { describe, expect, test } from "bun:test";
import { CUT_EXIT, engineRunners, maybeText, refusal, STOPPED, STOPPED_EXIT, text, TIMEOUT_MS, type Engine, type Tool } from "./shared.ts";

/** An engine whose process runner answers with `run`, and records what it was given. */
function engine(run: Engine["process"]["run"]) {
  const calls: { argv: readonly string[]; init?: { timeoutMs?: number } }[] = [];
  const $: Engine = {
    process: {
      run: (argv, init) => {
        calls.push({ argv, init });
        return run(argv, init);
      },
    },
  };
  return { $, calls };
}

describe("the engine's runners", () => {
  test("a run is passed through with its program, a time limit, and its whole answer", async () => {
    const { $, calls } = engine(async () => ({ exitCode: 1, stdout: "out", stderr: "err" }));

    const ran = await engineRunners($).git(["status", "--porcelain"]);

    expect(ran).toEqual({ exitCode: 1, stdout: "out", stderr: "err" });
    expect(calls).toEqual([{ argv: ["git", "status", "--porcelain"], init: { timeoutMs: TIMEOUT_MS } }]);
  });

  test("a run the engine rejects is a failed run, not a throw, and says it was stopped", async () => {
    const { $ } = engine(async () => {
      throw new Error("timed out");
    });

    const ran = await engineRunners($).gh(["pr", "list", "--json", "number"]);

    expect(ran.exitCode).toBe(STOPPED_EXIT);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toBe(`gh pr list ${STOPPED}: timed out`);
  });

  test("output cut at the engine's limit is a failed run, so no list is read short", async () => {
    const { $ } = engine(async () => ({ exitCode: 0, stdout: "abc refs/heads/x\nde", stderr: "", isStdoutTruncated: true }));

    expect(await engineRunners($).git(["ls-remote", "--heads", "origin"])).toEqual({
      exitCode: CUT_EXIT,
      stdout: "",
      stderr: "the output of git ls-remote --heads is too long to read whole",
    });
  });
});

describe("a tool's input", () => {
  test("an empty string is refused, with the key", () => {
    expect(() => text({ name: "" }, "name")).toThrow('name must be a string that is not empty, got ""');
    expect(() => maybeText({ base: "" }, "base")).toThrow('base must be a string that is not empty, got ""');
  });

  test("a string is taken, and a missing optional one is undefined", () => {
    expect(text({ name: "feat/11-second" }, "name")).toBe("feat/11-second");
    expect(maybeText({}, "base")).toBeUndefined();
  });
});

describe("a refusal", () => {
  const tool: Tool = { name: "stack_move", description: "", inputSchema: {}, handler: async () => null, beforeRetry: "call stack_status first" };

  test("a throw with no message still says the handler failed", () => {
    expect(refusal(tool, "")).toBe("stack_move: its handler failed without saying why");
  });

  test("a stopped run gets the tool's note on what to check before a retry", () => {
    expect(refusal(tool, `git push ${STOPPED}: timed out`)).toBe(
      `stack_move: git push ${STOPPED}: timed out. If it was stopped, it may already have written, so call stack_status first`,
    );
  });
});
