import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store";
import { adopt } from "../src/store/contexts";
import { type AgentSessionSeen, recordActive } from "../src/store/history";
import { cli, type Cli, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

function freshStore(): Database {
  const dir = mkdtempSync(join(tmpdir(), "tms-history-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
}

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const SCRATCH = "22222222-2222-4222-8222-222222222222";
const AGENT = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const seen = (fields: Partial<AgentSessionSeen> = {}): AgentSessionSeen => ({
  agentId: AGENT,
  tmsId: QUOTAS,
  sessionName: "impl-quotas",
  directory: "/home/paul/sietch",
  configDir: "/home/paul/.claude",
  ...fields,
});

interface AgentRow {
  agentId: string;
  tmsId: string;
  sessionName: string;
  directory: string;
  configDir: string;
}
interface HistoryRow {
  context: string;
  agentId: string;
  recordedAt: number;
  lastActive: number | null;
}
const agentRows = (db: Database) =>
  db
    .query<AgentRow, []>(
      `SELECT agent_id AS agentId, tms_id AS tmsId, session_name AS sessionName, directory, config_dir AS configDir
       FROM agent_sessions ORDER BY agent_id`,
    )
    .all();
const historyRows = (db: Database) =>
  db
    .query<HistoryRow, []>(
      `SELECT c.context_key AS context, h.agent_id AS agentId, h.recorded_at AS recordedAt, h.last_active AS lastActive
       FROM context_history h JOIN contexts c ON c.id = h.context_id ORDER BY c.context_key, h.agent_id`,
    )
    .all();
const recordedAt = (db: Database, name: string) =>
  db.query<{ t: number }, [string]>("SELECT recorded_at AS t FROM contexts WHERE context_key = ?").get(name)?.t;

describe("recordActive", () => {
  test("Scenario: A start in a member is recorded", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 1000);
    expect(recordActive(db, seen(), 2000)).toBe(true);
    expect(agentRows(db)).toEqual([
      { agentId: AGENT, tmsId: QUOTAS, sessionName: "impl-quotas", directory: "/home/paul/sietch", configDir: "/home/paul/.claude" },
    ]);
    expect(historyRows(db)).toEqual([{ context: "Spice quotas", agentId: AGENT, recordedAt: 2000, lastActive: 2000 }]);
    expect(recordedAt(db, "Spice quotas")).toBe(2000);
    // Only the context the session is a member of is recorded.
    expect(recordedAt(db, "Arrakis")).toBe(1000);
  });

  test("Scenario: An end moves only the last active time", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 1000);
    recordActive(db, seen(), 2000);
    recordActive(db, seen(), 3000);
    expect(historyRows(db)).toEqual([{ context: "Spice quotas", agentId: AGENT, recordedAt: 2000, lastActive: 3000 }]);
    expect(recordedAt(db, "Spice quotas")).toBe(3000);
  });

  test("Scenario: A start repeated for the same agent session adds nothing", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 1000);
    recordActive(db, seen(), 2000);
    recordActive(db, seen(), 2000);
    expect(agentRows(db)).toHaveLength(1);
    expect(historyRows(db)).toHaveLength(1);
  });

  test("Scenario: Nothing is recorded outside a member", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 1000);
    expect(recordActive(db, seen({ tmsId: SCRATCH, sessionName: "scratch" }), 2000)).toBe(false);
    expect(agentRows(db)).toEqual([]);
    expect(historyRows(db)).toEqual([]);
    expect(recordedAt(db, "Spice quotas")).toBe(1000);
  });

  test("the agent session row follows the session it was last recorded in", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 1000);
    adopt(db, SCRATCH, ["Scratch"], 1000);
    recordActive(db, seen(), 2000);
    recordActive(db, seen({ tmsId: SCRATCH, sessionName: "scratch", directory: "/home/paul/caladan" }), 3000);
    expect(agentRows(db)).toEqual([
      { agentId: AGENT, tmsId: SCRATCH, sessionName: "scratch", directory: "/home/paul/caladan", configDir: "/home/paul/.claude" },
    ]);
    expect(historyRows(db)).toEqual([
      { context: "Scratch", agentId: AGENT, recordedAt: 3000, lastActive: 3000 },
      { context: "Spice quotas", agentId: AGENT, recordedAt: 2000, lastActive: 2000 },
    ]);
  });
});

describe.skipIf(!hasTmux)("tms agent start and end", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-history-record");
    for (const name of ["impl-quotas", "scratch"]) server.tmux("new-session", "-d", "-s", name);
  });
  afterAll(() => server.kill());

  const tmsIdOf = (name: string) => server.tmux("show-options", "-qv", "-t", `=${name}:`, "@tms_id");
  const storeOf = (tms: Cli) => join(tms.stateHome, "tms", "tms.db");
  const PAYLOAD = JSON.stringify({
    v: 1,
    mod: "0.1.0",
    session_id: AGENT,
    config_dir: "/home/paul/.claude",
    cwd: "/home/paul/sietch",
  });

  /** A `tms` from inside `session`, sharing its state with `admin`, and the store's rows. */
  function from(session: string, admin: Cli) {
    const tms = cli(server, { session, env: { XDG_STATE_HOME: admin.stateHome, TMS_CONFIG_PATH: admin.configPath } });
    const read = <T>(f: (db: Database) => T): T => {
      const db = openStore({ TMS_STATE_PATH: storeOf(admin) });
      try {
        return f(db);
      } finally {
        db.close();
      }
    };
    return { tms, read };
  }

  describe("Scenario: A start in a member is recorded", () => {
    test("the agent session, one context history row and the context's recorded time, all at that moment", async () => {
      const admin = cli(server);
      expect((await admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
      const { tms, read } = from("impl-quotas", admin);

      const before = Date.now();
      expect(await tms.withStdin(PAYLOAD, "agent", "start")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const after = Date.now();

      expect(read(agentRows)).toEqual([
        {
          agentId: AGENT,
          tmsId: tmsIdOf("impl-quotas"),
          sessionName: "impl-quotas",
          directory: "/home/paul/sietch",
          configDir: "/home/paul/.claude",
        },
      ]);
      const [row, ...rest] = read(historyRows);
      expect(rest).toEqual([]);
      expect(row!.context).toBe("Spice quotas");
      expect(row!.recordedAt).toBeGreaterThanOrEqual(before);
      expect(row!.recordedAt).toBeLessThanOrEqual(after);
      expect(row!.lastActive).toBe(row!.recordedAt);
      expect(read((db) => recordedAt(db, "Spice quotas"))).toBe(row!.recordedAt);
    });
  });

  describe("Scenario: An end moves only the last active time", () => {
    test("the row keeps its first recorded time, has the later time as last active, and stays one row", async () => {
      const admin = cli(server);
      expect((await admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
      const { tms, read } = from("impl-quotas", admin);
      expect((await tms.withStdin(PAYLOAD, "agent", "start")).exitCode).toBe(0);
      const [started] = read(historyRows);
      await Bun.sleep(5);

      expect(await tms.withStdin(PAYLOAD, "agent", "end")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const rows = read(historyRows);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.recordedAt).toBe(started!.recordedAt);
      expect(rows[0]!.lastActive).toBeGreaterThan(started!.lastActive!);
    });
  });

  describe("Scenario: A start repeated for the same agent session adds nothing", () => {
    test("still one agent session and one context history row", async () => {
      const admin = cli(server);
      expect((await admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
      const { tms, read } = from("impl-quotas", admin);
      expect((await tms.withStdin(PAYLOAD, "agent", "start")).exitCode).toBe(0);
      expect((await tms.withStdin(PAYLOAD, "agent", "start")).exitCode).toBe(0);
      expect(read(agentRows)).toHaveLength(1);
      expect(read(historyRows)).toHaveLength(1);
    });
  });

  describe("Scenario: Nothing is recorded outside a member", () => {
    test('a start in "scratch", which has a session id and no context, records nothing and exits 0', async () => {
      const admin = cli(server);
      expect((await admin("context", "adopt", "Scratch", "--session", "scratch")).exitCode).toBe(0);
      expect((await admin("context", "release", "--session", "scratch")).exitCode).toBe(0);
      expect(tmsIdOf("scratch")).not.toBe("");
      const { tms, read } = from("scratch", admin);

      expect(await tms.withStdin(PAYLOAD, "agent", "start")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(read(agentRows)).toEqual([]);
      expect(read(historyRows)).toEqual([]);
    });
  });

  describe("Scenario: The store is never created by a report", () => {
    test("start and end with a full payload leave no store file, and both exit 0", async () => {
      // "impl-quotas" carries an id from the scenarios above; this state directory has no store.
      expect(tmsIdOf("impl-quotas")).not.toBe("");
      const tms = cli(server, { session: "impl-quotas" });
      for (const event of ["start", "end"]) {
        expect(await tms.withStdin(PAYLOAD, "agent", event)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      expect(existsSync(storeOf(tms))).toBe(false);
    });
  });

  describe("Scenario: A report without an agent id is dropped", () => {
    test("no payload, a payload that is not JSON, and one with no session id record nothing and exit 0", async () => {
      const admin = cli(server);
      expect((await admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
      const { tms, read } = from("impl-quotas", admin);
      const noAgentId = JSON.stringify({ v: 1, mod: "0.1.0", config_dir: "/home/paul/.claude", cwd: "/home/paul/sietch" });

      expect(await tms("agent", "start")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      for (const stdin of ["", "spice", noAgentId]) {
        expect(await tms.withStdin(stdin, "agent", "start")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      expect(read(agentRows)).toEqual([]);
      expect(read(historyRows)).toEqual([]);
    });
  });

  describe("what goes wrong never fails the harness", () => {
    test("a pane that doesn't exist exits 0 and is logged", async () => {
      const admin = cli(server);
      expect((await admin("context", "adopt", "Atreides", "--session", "impl-quotas")).exitCode).toBe(0);
      const ran = await admin.withStdin(PAYLOAD, "agent", "start", "--pane", "%999");
      expect(ran).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(await Bun.file(join(admin.stateHome, "tms", "resolvers.log")).text()).toContain("pane=%999 agent start");
    });

    test("a missing cwd and config_dir are recorded as empty text", async () => {
      const admin = cli(server);
      expect((await admin("context", "adopt", "Atreides", "--session", "impl-quotas")).exitCode).toBe(0);
      const { tms, read } = from("impl-quotas", admin);
      expect((await tms.withStdin(JSON.stringify({ v: 1, session_id: AGENT }), "agent", "end")).exitCode).toBe(0);
      expect(read(agentRows).map((row) => [row.directory, row.configDir])).toEqual([["", ""]]);
    });
  });
});
