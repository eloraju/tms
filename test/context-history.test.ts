import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HistoryEntry } from "../src/contexts";
import { cli, type Cli, hasTmux, type Server, startServer } from "./helpers/e2e";

const AGENT_A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const AGENT_B = "8d0f7780-8536-41ef-a55c-f18ad2a01bf8";
const AGENT_C = "9e1a8891-9647-42f0-b66d-a29be3b12c09";

const payload = (agentId: string, cwd = "/home/paul/sietch") =>
  JSON.stringify({ v: 1, mod: "0.1.0", session_id: agentId, config_dir: "/home/paul/.claude", cwd });

describe.skipIf(!hasTmux)("tms context history", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-history");
  });
  afterAll(() => server.kill());

  /** A fresh session on the server, named `name` plus a counter, so tests don't share one. */
  let sessions = 0;
  const session = (name: string) => {
    const unique = `${name}-${++sessions}`;
    server.tmux("new-session", "-d", "-s", unique);
    return unique;
  };
  /** A `tms` from inside `name`, sharing the state and config of `admin`. */
  const from = (name: string, admin: Cli) =>
    cli(server, { session: name, env: { XDG_STATE_HOME: admin.stateHome, TMS_CONFIG_PATH: admin.configPath } });
  const ok = async (ran: Promise<{ exitCode: number; stderr: string }>) => {
    const { exitCode, stderr } = await ran;
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  };
  const entriesOf = async (admin: Cli, path: string): Promise<HistoryEntry[]> => {
    const ran = await admin("context", "history", path, "--json");
    expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: "" });
    return (JSON.parse(ran.stdout) as { entries: HistoryEntry[] }).entries;
  };

  describe("Scenario: Context history survives the sessions", () => {
    test("an agent session of a killed member is listed with every field", async () => {
      const admin = cli(server);
      const name = session("impl-quotas");
      await ok(admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", name));
      const before = Date.now();
      await ok(from(name, admin).withStdin(payload(AGENT_A), "agent", "start"));
      await ok(from(name, admin).withStdin(payload(AGENT_A), "agent", "end"));
      const after = Date.now();
      server.tmux("kill-session", "-t", `=${name}`);

      const [entry, ...rest] = await entriesOf(admin, "Atreides / Arrakis / Spice quotas");
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({
        agentId: AGENT_A,
        directory: "/home/paul/sietch",
        configDir: "/home/paul/.claude",
        session: name,
        context: ["Atreides", "Arrakis", "Spice quotas"],
        pastContexts: [],
      });
      const lastActive = Date.parse(entry!.lastActive!);
      expect(lastActive).toBeGreaterThanOrEqual(before);
      expect(lastActive).toBeLessThanOrEqual(after);

      // The context is archived now, and the text lists the entry too.
      const text = await admin("context", "history", "Atreides / Arrakis / Spice quotas");
      expect(text.exitCode).toBe(0);
      expect(text.stdout).toContain(AGENT_A);
      expect(text.stdout).toContain(name);
    });
  });

  describe("Scenario: Context history includes inner contexts and every agent session of a member", () => {
    test("two agent sessions of one member and one of another, each with the path it ran in", async () => {
      const admin = cli(server);
      const quotas = session("impl-quotas");
      const caladan = session("impl-caladan");
      await ok(admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", quotas));
      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", caladan));
      await ok(from(quotas, admin).withStdin(payload(AGENT_A), "agent", "start"));
      await ok(from(quotas, admin).withStdin(payload(AGENT_B), "agent", "start"));
      await ok(from(caladan, admin).withStdin(payload(AGENT_C, "/home/paul/caladan"), "agent", "start"));

      const entries = await entriesOf(admin, "Atreides");
      expect(entries.map((entry) => [entry.agentId, entry.context])).toEqual(
        expect.arrayContaining([
          [AGENT_A, ["Atreides", "Arrakis", "Spice quotas"]],
          [AGENT_B, ["Atreides", "Arrakis", "Spice quotas"]],
          [AGENT_C, ["Atreides", "Caladan"]],
        ]),
      );
      expect(entries).toHaveLength(3);
    });
  });

  describe("Scenario: Context history follows a moved context", () => {
    test("the entries are the same after the move, apart from the path", async () => {
      const admin = cli(server);
      const name = session("impl-quotas");
      await ok(admin("context", "adopt", "Spice quotas", "--session", name));
      await ok(from(name, admin).withStdin(payload(AGENT_A), "agent", "start"));
      await ok(from(name, admin).withStdin(payload(AGENT_B), "agent", "end"));
      const before = await entriesOf(admin, "Spice quotas");
      expect(before).toHaveLength(2);

      await ok(admin("context", "move", "Spice quotas", "--under", "Atreides / Arrakis"));
      const after = await entriesOf(admin, "Atreides / Arrakis / Spice quotas");
      expect(after).toEqual(before.map((entry) => ({ ...entry, context: ["Atreides", "Arrakis", "Spice quotas"] })));
    });
  });

  describe("Scenario: An agent session can parse it", () => {
    test("--json gives { entries } with the same entries the text shows", async () => {
      const admin = cli(server);
      const quotas = session("impl-quotas");
      const caladan = session("impl-caladan");
      await ok(admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", quotas));
      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", caladan));
      await ok(from(quotas, admin).withStdin(payload(AGENT_A), "agent", "start"));
      await ok(from(caladan, admin).withStdin(payload(AGENT_C), "agent", "start"));

      const json = await admin("context", "history", "Atreides", "--json");
      expect(json.exitCode).toBe(0);
      const parsed = JSON.parse(json.stdout) as { entries: HistoryEntry[] };
      expect(Object.keys(parsed)).toEqual(["entries"]);
      expect(parsed.entries.map((entry) => entry.agentId).toSorted()).toEqual([AGENT_A, AGENT_C].toSorted());
      const text = await admin("context", "history", "Atreides");
      for (const entry of parsed.entries) expect(text.stdout).toContain(entry.agentId);
    });
  });

  describe("Scenario: A path that does not exist is refused", () => {
    test('a missing inner context prints no context "<path>" and exits 1', async () => {
      const admin = cli(server);
      const name = session("impl-atreides");
      await ok(admin("context", "adopt", "Atreides", "--session", name));
      expect(await admin("context", "history", "Atreides / Giedi Prime")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides / Giedi Prime"\n',
      });
    });

    test("with no store file at all it does the same, and creates no store", async () => {
      const admin = cli(server);
      expect(await admin("context", "history", "Atreides / Giedi Prime")).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: 'tms: no context "Atreides / Giedi Prime"\n',
      });
      expect(existsSync(join(admin.stateHome, "tms", "tms.db"))).toBe(false);
    });
  });

  describe("Scenario: Text and JSON hold the same entries", () => {
    test("every field of both entries in JSON, and the text shows both agent ids with never for one", async () => {
      const admin = cli(server);
      const scratch = session("scratch");
      // AGENT_B runs in Scratch first, so it has a past context in Caladan, where it is never active.
      await ok(admin("context", "adopt", "Scratch", "--session", scratch));
      await ok(from(scratch, admin).withStdin(payload(AGENT_B), "agent", "start"));
      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", scratch));
      await ok(from(scratch, admin).withStdin(payload(AGENT_A), "agent", "start"));

      const entries = await entriesOf(admin, "Atreides / Caladan");
      expect(entries).toHaveLength(2);
      const [active, never] = entries;
      expect(active).toEqual({
        agentId: AGENT_A,
        directory: "/home/paul/sietch",
        configDir: "/home/paul/.claude",
        session: scratch,
        context: ["Atreides", "Caladan"],
        pastContexts: [],
        lastActive: expect.any(String),
      });
      expect(never).toEqual({
        agentId: AGENT_B,
        directory: "/home/paul/sietch",
        configDir: "/home/paul/.claude",
        session: scratch,
        context: ["Atreides", "Caladan"],
        pastContexts: [["Scratch"]],
        lastActive: null,
      });

      const text = await admin("context", "history", "Atreides / Caladan");
      expect(text.exitCode).toBe(0);
      const lines = text.stdout.split("\n");
      const lineOf = (id: string) => lines.find((line) => line.includes(id)) ?? "";
      expect(lineOf(AGENT_A)).not.toContain("never");
      expect(lineOf(AGENT_B)).toContain("never");
      expect(text.stdout).toContain("Scratch");
    });
  });

  describe("the command", () => {
    test("a context with no entries prints nothing and exits 0", async () => {
      const admin = cli(server);
      await ok(admin("context", "adopt", "Harkonnen", "--session", session("feyd")));
      expect(await admin("context", "history", "Harkonnen")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    });

    test("no path, two paths and --session are refused with the usage and exit 2", async () => {
      const admin = cli(server);
      for (const args of [[], ["Atreides", "Harkonnen"], ["Atreides", "--session", "feyd"]]) {
        const ran = await admin("context", "history", ...args);
        expect(ran.exitCode).toBe(2);
        expect(ran.stderr).toContain("tms context history");
      }
    });

    test("an invalid path is refused", async () => {
      const ran = await cli(server)("context", "history", "Atreides / ");
      expect(ran.exitCode).toBe(1);
      expect(ran.stderr).toContain("invalid path");
    });
  });
});
