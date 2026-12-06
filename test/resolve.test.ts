import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig, type Resolver } from "../src/config";
import { logFailures, logPath, resolve, resolversFor, type ResolveInput } from "../src/commands/agent/resolve";

const configWith = (done: Resolver[], resolverTimeoutMs = 2000) =>
  parseConfig(JSON.stringify({ agent: { resolverTimeoutMs, resolvers: { done } } }), "/cfg.json").config;

const input = (overrides: Partial<ResolveInput> = {}): ResolveInput => ({
  reported: "done",
  previous: "running",
  pane: "%1",
  source: "claude-code",
  payload: new TextEncoder().encode('{"last":"Want me to commit?"}'),
  ...overrides,
});

describe("resolve", () => {
  test("the first resolver to print a state decides", async () => {
    const config = configWith([{ command: "true" }, { command: "echo waiting" }, { command: "echo running" }]);
    const { state, attempts } = await resolve(config, input());
    expect(state).toBe("waiting");
    expect(attempts.map((a) => a.outcome)).toEqual(["deferred", "decided"]);
  });

  test("a resolver may answer idle", async () => {
    expect((await resolve(configWith([{ command: "echo idle" }]), input())).state).toBe("idle");
  });

  test("nobody answering keeps the reported state", async () => {
    expect((await resolve(configWith([{ command: "true" }]), input())).state).toBe("done");
    expect((await resolve(configWith([]), input())).state).toBe("done");
  });

  test("resolvers for another source are skipped; ones without a source apply to all", async () => {
    const config = configWith([{ source: "codex", command: "echo running" }, { command: "echo waiting" }]);
    const { state, attempts } = await resolve(config, input());
    expect(state).toBe("waiting");
    expect(attempts[0]).toMatchObject({ outcome: "skipped" });
    expect(resolversFor(config, "done", "claude-code")).toHaveLength(1);
    expect(resolversFor(config, "running", "claude-code")).toHaveLength(0);
  });

  test("gets the payload on stdin and the call in its environment", async () => {
    const config = configWith([
      {
        command: `grep -q 'commit?' && [ "$TMS_STATE/$TMS_PREVIOUS_STATE/$TMS_PANE/$TMS_SOURCE" = done/running/%1/claude-code ] && echo waiting`,
      },
    ]);
    expect((await resolve(config, input())).state).toBe("waiting");
  });

  test("a failing exit, bad output or a timeout moves on", async () => {
    const config = configWith(
      [
        { command: "echo waiting; echo boom >&2; exit 3" },
        { command: "echo maybe" },
        { command: "sleep 5; echo waiting", timeoutMs: 100 },
        { command: "echo running" },
      ],
      2000,
    );
    const started = Date.now();
    const { state, attempts } = await resolve(config, input());
    expect(Date.now() - started).toBeLessThan(2000);
    expect(state).toBe("running");
    expect(attempts.map((a) => a.detail)).toEqual([
      "exited with 3: boom",
      'printed "maybe", not one of waiting, done, running, idle, clear',
      "timed out after 100ms",
      undefined,
    ]);
  });

  test("the shared timeout applies when a resolver sets none", async () => {
    const { attempts } = await resolve(configWith([{ command: "sleep 5" }], 100), input());
    expect(attempts[0]?.detail).toBe("timed out after 100ms");
  });

  test("failures go to the log under $XDG_STATE_HOME", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "tms-test-")) };
    const config = configWith([{ command: "exit 1" }, { command: "true" }]);
    const call = input();
    logFailures(call, (await resolve(config, call)).attempts, env);
    const lines = readFileSync(logPath(env), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/pane=%1 source=claude-code reported=done resolver #1 \(exit 1\): exited with 1$/);
  });
});
