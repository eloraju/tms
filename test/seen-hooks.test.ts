import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  instructions,
  NEXT_BINDING,
  SEEN_HOOK_LINES,
  seenHookLines,
  SUMMARY_CALL,
  SUMMARY_HOOK_LINES,
} from "../src/commands/agent/setup";
import { usage as nextUsage } from "../src/commands/next";
import { seenHooksIn } from "../src/tmux";
import { hasTmux, startServer } from "./helpers/e2e";

const server = startServer("tms-hooks");

/** Runs tmux on the test's own server. */
function tmux(...args: string[]) {
  const { exitCode, stdout, stderr } = server.run(...args);
  return { ok: exitCode === 0, out: stdout, err: stderr };
}

afterAll(() => {
  server.kill();
});

/** Writes lines to a file and loads it into the test's server. */
function load(lines: readonly string[]) {
  const file = join(mkdtempSync(join(tmpdir(), "tms-hooks-")), "hooks.conf");
  writeFileSync(file, lines.join("\n") + "\n");
  return tmux("source-file", file);
}

const slots = (lines: readonly string[]) => lines.map((line) => line.match(/^set-hook -g '([a-z-]+\[\d+\])'/)?.[1]);

describe("the tmux lines that mark a pane as seen", () => {
  test("cover a session, window and pane change, and a client attaching", () => {
    const hooks = SEEN_HOOK_LINES.map((line) => line.match(/^set-hook -g '([a-z-]+)\[\d+\]'/)?.[1]);
    expect(hooks).toEqual(["client-session-changed", "session-window-changed", "window-pane-changed", "client-attached"]);
  });

  test("start no process, and take a slot of their own instead of replacing the user's hooks", () => {
    for (const line of SEEN_HOOK_LINES) {
      expect(line).not.toContain("run-shell");
      expect(line).not.toMatch(/\brun\b/);
      expect(line).toMatch(/^set-hook -g '[a-z-]+\[\d+\]' /);
    }
  });

  test("are in the setup text", () => {
    for (const line of SEEN_HOOK_LINES) expect(instructions()).toContain(line);
  });

  test.skipIf(!hasTmux)("load into tmux, twice, beside a hook the user already has", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tms-hooks-")), "seen.conf");
    writeFileSync(file, SEEN_HOOK_LINES.join("\n") + "\n");
    expect(tmux("new-session", "-d", "-s", "caladan", "cat").ok).toBe(true);
    tmux("set-hook", "-g", "client-session-changed[3]", "display-message kept");

    const first = tmux("source-file", file);
    expect(first.err).toBe("");
    expect(first.ok).toBe(true);
    expect(tmux("source-file", file).ok).toBe(true);

    const hooks = tmux("show-hooks", "-g").out;
    expect(hooks).toContain("client-session-changed[3] display-message kept");
    expect(hooks.match(/client-session-changed\[\d+\]/g)).toHaveLength(2);
    expect(hooks).toContain("@agent_seen 1");
  });
});

describe("the status-bar variant of the seen-hook lines", () => {
  test("use the same hooks and slots as slice 1's, so loading one replaces the other", () => {
    expect(slots(SUMMARY_HOOK_LINES)).toEqual(slots(SEEN_HOOK_LINES));
  });

  test("start the guarded summary call in the background only for an unseen done pane in an attached session", () => {
    expect(SUMMARY_CALL).toBe("command -v tms >/dev/null 2>&1 && tms agent summary >/dev/null 2>&1 || true");
    for (const line of SUMMARY_HOOK_LINES) {
      const [, condition, then, otherwise] =
        line.match(/"if -F '([^']*)' '([^']*)' \\"(.*)\\""$/) ?? [];
      expect(condition).toBe("#{&&:#{session_attached},#{&&:#{==:#{@agent_state},done},#{!=:#{@agent_seen},1}}}");
      expect(then).toBe(`set-option -p @agent_seen 1 ; run-shell -b \\"${SUMMARY_CALL}\\"`);
      // Every other pane: slice 1's command, which starts no process.
      expect(otherwise).toBe("if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'");
    }
  });

  test("the setup text prints the variant that fits the config, and says to load it again on a change", () => {
    const on = instructions(true);
    const off = instructions(false);
    for (const line of SUMMARY_HOOK_LINES) {
      expect(on).toContain(line);
      expect(off).not.toContain(line);
    }
    for (const line of SEEN_HOOK_LINES) {
      expect(off).toContain(line);
      expect(on).not.toContain(line);
    }
    expect(off).not.toContain("run-shell -b");
    for (const text of [on, off]) expect(text).toContain("turning the status bar on or off");
    expect(seenHookLines(true)).toEqual(SUMMARY_HOOK_LINES);
    expect(seenHookLines(false)).toEqual(SEEN_HOOK_LINES);
  });

  test.skipIf(!hasTmux)("both variants load twice beside a user's hook, one entry per hook, and replace each other", () => {
    expect(tmux("new-session", "-d", "-s", "arrakis", "cat").ok).toBe(true);
    tmux("set-hook", "-g", "window-pane-changed[4]", "display-message kept");
    // Window hooks are listed by show-hooks -w.
    const hooks = () => tmux("show-hooks", "-g").out + tmux("show-hooks", "-gw").out;
    const entries = () => SEEN_HOOK_LINES.map((_, i) => hooks().split(slots(SEEN_HOOK_LINES)[i]!).length - 1);

    for (const lines of [SUMMARY_HOOK_LINES, SUMMARY_HOOK_LINES]) {
      const loaded = load(lines);
      expect(loaded.err).toBe("");
      expect(loaded.ok).toBe(true);
    }
    expect(entries()).toEqual([1, 1, 1, 1]);
    expect(seenHooksIn(hooks())).toBe("summary");

    expect(load(SEEN_HOOK_LINES).ok).toBe(true);
    expect(load(SEEN_HOOK_LINES).ok).toBe(true);
    expect(entries()).toEqual([1, 1, 1, 1]);
    expect(hooks()).not.toContain("run-shell");
    expect(seenHooksIn(hooks())).toBe("plain");

    expect(load(SUMMARY_HOOK_LINES).ok).toBe(true);
    expect(seenHooksIn(hooks())).toBe("summary");
    expect(hooks()).toContain("window-pane-changed[4] display-message kept");
  });
});

describe("seenHooksIn", () => {
  test("no seen hook: null", () => {
    expect(seenHooksIn("")).toBeNull();
    expect(seenHooksIn("client-session-changed[3] display-message kept\n")).toBeNull();
  });
});

describe("the tms next binding", () => {
  test("is a run-shell of tms next, in the setup text and the usage", () => {
    expect(NEXT_BINDING).toBe("bind-key N run-shell 'tms next'");
    expect(instructions()).toContain(NEXT_BINDING);
    expect(nextUsage).toContain(NEXT_BINDING);
  });

  test.skipIf(!hasTmux)("loads into tmux", () => {
    expect(tmux("new-session", "-d", "-s", "giedi", "cat").ok).toBe(true);
    const file = join(mkdtempSync(join(tmpdir(), "tms-next-")), "next.conf");
    writeFileSync(file, NEXT_BINDING + "\n");
    const loaded = tmux("source-file", file);
    expect(loaded.err).toBe("");
    expect(tmux("list-keys", "-T", "prefix").out).toMatch(/-T prefix\s+N\s+run-shell "tms next"/);
  });
});

