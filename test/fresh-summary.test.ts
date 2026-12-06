import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NEXT_BINDING, SEEN_HOOK_LINES, SUMMARY_HOOK_LINES } from "../src/commands/agent/setup";
import { cli, ENTRY, hasTmux, startServer, until } from "./helpers/e2e";

/**
 * The status bar kept fresh by the seen hooks and `tms next`, end to end: a server of the test's
 * own with a client attached from a second server, and a `tms` on the server's PATH that logs each
 * call before it runs this checkout.
 */
const dir = mkdtempSync(join(tmpdir(), "tms-fresh-"));
const BIN = join(dir, "bin");
const LOG = join(dir, "calls.log");
const CONFIG = join(dir, "on.json");

// The server's hooks run the logging `tms` below with the same config and state as the test's calls.
const env = { PATH: `${BIN}:${process.env.PATH}`, TMS_CONFIG_PATH: CONFIG, XDG_STATE_HOME: dir, TMS_LOG: LOG };
const server = startServer("tms-fresh", { env });
const outer = startServer("tms-fresh-outer");
const { tmux } = server;

/** Runs tms against the test's server, as a harness hook would; not logged. */
const tms = cli(server, { env });

const plain = (s: string) => s.replace(/#\[[^\]]*\]/g, "");
const bar = () => plain(tmux("show-options", "-gqv", "@tms_status"));
const calls = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean) : []);
const onScreen = () => tmux("list-clients", "-F", "#{client_session}");
const paneOf = (session: string) => tmux("display-message", "-p", "-t", `=${session}:`, "#{pane_id}");

/** Loads lines into the test's server. */
function load(lines: readonly string[]) {
  const file = join(dir, "lines.conf");
  writeFileSync(file, lines.join("\n") + "\n");
  tmux("source-file", file);
}

/** Presses the prefix and a key in the attached client. */
const press = (key: string) => outer.tmux("send-keys", "-t", "=outer:", "C-b", key);

beforeAll(async () => {
  if (!hasTmux) return;
  mkdirSync(BIN);
  writeFileSync(join(BIN, "tms"), `#!/bin/sh\necho "$*" >> "$TMS_LOG"\nexec bun "${ENTRY}" "$@"\n`);
  chmodSync(join(BIN, "tms"), 0o755);
  writeFileSync(CONFIG, JSON.stringify({ statusBar: { enabled: true } }));

  // Agent panes run something other than a shell, or their markers count as left over.
  for (const name of ["host", "arrakis", "giedi", "caladan", "kaitain"]) tmux("new-session", "-d", "-s", name, "cat");
  load([...SUMMARY_HOOK_LINES, NEXT_BINDING]);
  outer.tmux("new-session", "-d", "-s", "outer", "-x", "120", "-y", "30", `env -u TMUX tmux -L ${server.name} attach -t =host`);
  await until(() => onScreen() === "host");

  await tms("agent", "status", "--pane", paneOf("arrakis"), "waiting");
  await tms("agent", "status", "--pane", paneOf("giedi"), "waiting");
  await tms("agent", "status", "--pane", paneOf("caladan"), "done");
  await tms("agent", "status", "--pane", paneOf("kaitain"), "running");
});

afterAll(() => {
  outer.kill();
  server.kill();
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!hasTmux)("the status bar stays fresh when panes are seen", () => {
  test("a client is attached, and the bar counts the panes", () => {
    expect(onScreen()).toBe("host");
    expect(bar()).toBe("!2 ✓1");
  });

  test("a switch to a waiting or running pane marks it seen and starts no process", async () => {
    rmSync(LOG, { force: true });
    tmux("switch-client", "-t", "=arrakis");
    tmux("switch-client", "-t", "=kaitain");
    tmux("switch-client", "-t", "=host");
    await Bun.sleep(500);
    expect(calls()).toEqual([]);
    expect(tmux("show-options", "-pqv", "-t", "=arrakis:", "@agent_seen")).toBe("1");
  });

  test("a tmux switch to the unseen done pane rebuilds the bar, once", async () => {
    tmux("switch-client", "-t", "=caladan");
    expect(await until(() => bar() === "!2")).toBe(true);
    expect(calls()).toEqual(["agent summary"]);

    tmux("switch-client", "-t", "=host");
    tmux("switch-client", "-t", "=caladan");
    await Bun.sleep(500);
    expect(calls()).toEqual(["agent summary"]);
  }, 15_000);

  test("tms next rewrites it after its switch, with the plain seen hooks loaded", async () => {
    load(SEEN_HOOK_LINES);
    tmux("switch-client", "-t", "=host");
    await tms("agent", "status", "--pane", paneOf("caladan"), "running");
    await tms("agent", "status", "--pane", paneOf("caladan"), "done");
    expect(bar()).toBe("!2 ✓1");
    rmSync(LOG, { force: true });

    for (const session of ["arrakis", "giedi", "caladan"]) {
      press("N");
      expect(await until(() => onScreen() === session)).toBe(true);
    }
    expect(await until(() => bar() === "!2")).toBe(true);
    expect(calls()).toEqual(["next", "next", "next"]);
  }, 15_000);

  test("without tms on the server's PATH, the summary call fails quietly", async () => {
    load(SUMMARY_HOOK_LINES);
    tmux("set-environment", "-g", "PATH", "/usr/bin:/bin");
    tmux("set-option", "-pu", "-t", "=caladan:", "@agent_seen");
    tmux("switch-client", "-t", "=host");
    tmux("switch-client", "-t", "=caladan");
    await Bun.sleep(500);
    expect(tmux("show-options", "-pqv", "-t", "=caladan:", "@agent_seen")).toBe("1");
    expect(tmux("show-messages")).not.toMatch(/returned|not found/);
    expect(tmux("display-message", "-p", "-t", "=caladan:", "#{pane_in_mode}")).toBe("0");
  });
});
