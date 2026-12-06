import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { statusToWrite } from "../src/commands/agent/summary";
import { parseConfig } from "../src/config";
import type { PaneAgent } from "../src/tmux";
import { session } from "./fixtures";
import { cli, hasTmux, startServer } from "./helpers/e2e";

const server = startServer("tms-summary");
const { tmux } = server;
const ON = cli(server);
const OFF = cli(server);
writeFileSync(ON.configPath, JSON.stringify({ statusBar: { enabled: true } }));
writeFileSync(OFF.configPath, JSON.stringify({ statusBar: { enabled: false } }));

/** Runs tms with the status bar on or off. */
async function tms(config: typeof ON, ...args: string[]) {
  const { exitCode, stdout } = await config(...args);
  return { code: exitCode, out: stdout.trim() };
}

const status = () => tmux("show-options", "-gqv", "@tms_status");
const plain = (s: string) => s.replace(/#\[[^\]]*\]/g, "");
let arrakis = "";
let giedi = "";
let caladan = "";

beforeAll(() => {
  if (!hasTmux) return;
  // Agent panes run something other than a shell, or their markers count as left over.
  tmux("new-session", "-d", "-s", "arrakis", "cat");
  tmux("new-session", "-d", "-s", "giedi", "cat");
  tmux("new-session", "-d", "-s", "caladan", "cat");
  arrakis = tmux("display-message", "-p", "-t", "=arrakis:", "#{pane_id}");
  giedi = tmux("display-message", "-p", "-t", "=giedi:", "#{pane_id}");
  caladan = tmux("display-message", "-p", "-t", "=caladan:", "#{pane_id}");
});

afterAll(() => {
  server.kill();
});

describe.skipIf(!hasTmux)("@tms_status", () => {
  test("tms agent status rebuilds it after a change of state, clear included", async () => {
    expect((await tms(ON, "agent", "status", "--pane", arrakis, "waiting")).code).toBe(0);
    await tms(ON, "agent", "status", "--pane", giedi, "waiting");
    await tms(ON, "agent", "status", "--pane", caladan, "done");
    expect(plain(status())).toBe("!2 ✓1");
    await tms(ON, "agent", "status", "--pane", caladan, "clear");
    expect(plain(status())).toBe("!2");
  });

  test("a repeated state and --check write nothing", async () => {
    tmux("set-option", "-g", "@tms_status", "untouched");
    await tms(ON, "agent", "status", "--pane", arrakis, "waiting");
    await tms(ON, "agent", "status", "--pane", caladan, "done", "--check");
    expect(status()).toBe("untouched");
  });

  test("tms agent summary rebuilds it and prints it", async () => {
    const { code, out } = await tms(ON, "agent", "summary");
    expect(code).toBe(0);
    expect(plain(out)).toBe("!2");
    expect(status()).toBe(out);
  });

  test("nothing needs you: an empty string", async () => {
    await tms(ON, "agent", "status", "--pane", arrakis, "running");
    await tms(ON, "agent", "status", "--pane", giedi, "idle");
    expect(tmux("show-options", "-g", "@tms_status")).toBe("@tms_status ''");
  });

  test("with the status bar off, status writes nothing and summary removes a left-over value", async () => {
    tmux("set-option", "-g", "@tms_status", "left over");
    expect((await tms(OFF, "agent", "status", "--pane", arrakis, "waiting")).code).toBe(0);
    expect(status()).toBe("left over");
    const { code, out } = await tms(OFF, "agent", "summary");
    expect(code).toBe(0);
    expect(out).toContain("status bar is off");
    expect(tmux("show-options", "-g", "@tms_status")).toBe("");
  });
});

describe("statusToWrite: what the picker writes when it opens", () => {
  const on = parseConfig(JSON.stringify({ statusBar: { enabled: true } }), "/cfg.json").config;
  const off = parseConfig(JSON.stringify({ statusBar: { enabled: false } }), "/cfg.json").config;
  const agent = (pane: string, state: PaneAgent["state"]): PaneAgent =>
    ({ pane, state, since: 100, tasks: null, why: "", sessionId: "", configDir: "", mod: "" });
  const sessions = [
    session("arrakis", 100, { agents: [agent("%1", "waiting")] }),
    session("caladan", 100, { agents: [agent("%5", "done")] }),
  ];
  const fresh = "#[fg=#f7768e,bold]!1#[default] #[fg=#9ece6a]✓1#[default]";

  test("the summary of the snapshot, when it differs from the value read with it", () => {
    expect(statusToWrite(sessions, "#[fg=#f7768e,bold]!1#[default]", on)).toBe(fresh);
    expect(statusToWrite(sessions, null, on)).toBe(fresh);
  });

  test("nothing when it is already up to date", () => {
    expect(statusToWrite(sessions, fresh, on)).toBeNull();
    expect(statusToWrite([session("kaitain", 100)], "", on)).toBeNull();
  });

  test("an empty summary still replaces a stale one", () => {
    expect(statusToWrite([session("kaitain", 100)], fresh, on)).toBe("");
  });

  test("nothing with the status bar off", () => {
    expect(statusToWrite(sessions, "stale", off)).toBeNull();
  });
});
