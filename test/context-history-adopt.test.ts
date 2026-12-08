import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HistoryEntry } from "../src/contexts";
import { openStore } from "../src/store";
import { adopt } from "../src/store/contexts";
import { type AgentSessionRunning, recordActive } from "../src/store/history";
import { cli, type Cli, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

function freshStore(): Database {
  const dir = mkdtempSync(join(tmpdir(), "tms-history-adopt-"));
  scratchDirs.push(dir);
  return openStore({ TMS_STATE_PATH: join(dir, "tms.db") });
}

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ENDED = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const RUNNING = "8d0f7780-8536-41ef-a55c-f18ad2a01bf8";
const SPICE = ["Atreides", "Arrakis", "Spice quotas"];

const running = (fields: Partial<AgentSessionRunning> = {}): AgentSessionRunning => ({
  agentId: RUNNING,
  sessionName: "discover-quotas",
  directory: "/home/paul/sietch",
  configDir: "/home/paul/.claude",
  ...fields,
});

interface HistoryRow {
  context: string;
  agentId: string;
  recordedAt: number;
  lastActive: number | null;
}
const historyRows = (db: Database) =>
  db
    .query<HistoryRow, []>(
      `SELECT c.context_key AS context, h.agent_id AS agentId, h.recorded_at AS recordedAt, h.last_active AS lastActive
       FROM context_history h JOIN contexts c ON c.id = h.context_id ORDER BY c.context_key, h.agent_id`,
    )
    .all();
const rowsIn = (db: Database, context: string) => historyRows(db).filter((row) => row.context === context);
const agentRows = (db: Database) =>
  db
    .query<{ agentId: string; tmsId: string; sessionName: string; directory: string; configDir: string }, []>(
      `SELECT agent_id AS agentId, tms_id AS tmsId, session_name AS sessionName, directory, config_dir AS configDir
       FROM agent_sessions ORDER BY agent_id`,
    )
    .all();

/** A session `QUOTAS` in "Scratch" since 1000, with `ENDED` recorded there at 2000 and 3000. */
function scratchWithEnded(): Database {
  const db = freshStore();
  adopt(db, QUOTAS, ["Scratch"], 1000);
  const seen = { agentId: ENDED, tmsId: QUOTAS, sessionName: "discover-quotas", directory: "/home/paul/sietch", configDir: "" };
  recordActive(db, seen, 2000);
  recordActive(db, seen, 3000);
  return db;
}

describe("Scenario: The session's recorded agent sessions join the new context's history", () => {
  const db = scratchWithEnded();
  const before = rowsIn(db, "Scratch");
  adopt(db, QUOTAS, SPICE, 5000, []);

  test('that agent session has a row in "Spice quotas", first recorded at the adoption and with no last active time', () => {
    expect(rowsIn(db, "Spice quotas")).toEqual([{ context: "Spice quotas", agentId: ENDED, recordedAt: 5000, lastActive: null }]);
  });

  test('its row in "Scratch" is unchanged', () => {
    expect(before).toEqual([{ context: "Scratch", agentId: ENDED, recordedAt: 2000, lastActive: 3000 }]);
    expect(rowsIn(db, "Scratch")).toEqual(before);
  });
});

describe("Scenario: A running agent session is active in the context left and in the one joined", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Scratch"], 1000);
  recordActive(db, { ...running(), tmsId: QUOTAS }, 2000);
  adopt(db, QUOTAS, SPICE, 5000, [running()]);

  test('that agent session\'s row in "Scratch" has the adoption time as last active', () => {
    expect(rowsIn(db, "Scratch")).toEqual([{ context: "Scratch", agentId: RUNNING, recordedAt: 2000, lastActive: 5000 }]);
  });

  test('its row in "Spice quotas" has the adoption time as first recorded and as last active', () => {
    expect(rowsIn(db, "Spice quotas")).toEqual([{ context: "Spice quotas", agentId: RUNNING, recordedAt: 5000, lastActive: 5000 }]);
  });
});

describe("what an adoption writes", () => {
  test("a running agent session not yet recorded gets a row in the context left, first recorded at the adoption", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Scratch"], 1000);
    adopt(db, QUOTAS, SPICE, 5000, [running()]);
    expect(historyRows(db)).toEqual([
      { context: "Scratch", agentId: RUNNING, recordedAt: 5000, lastActive: 5000 },
      { context: "Spice quotas", agentId: RUNNING, recordedAt: 5000, lastActive: 5000 },
    ]);
  });

  test("the running agent session is written as seen now, under the session's current name", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Scratch"], 1000);
    recordActive(db, { ...running(), tmsId: QUOTAS, sessionName: "scratch", directory: "/home/paul/caladan" }, 2000);
    adopt(db, QUOTAS, SPICE, 5000, [running()]);
    expect(agentRows(db)).toEqual([
      { agentId: RUNNING, tmsId: QUOTAS, sessionName: "discover-quotas", directory: "/home/paul/sietch", configDir: "/home/paul/.claude" },
    ]);
  });

  test("from no context, the running agent sessions are recorded only in the context joined", () => {
    const db = freshStore();
    adopt(db, QUOTAS, ["Atreides", "Caladan"], 5000, [running()]);
    expect(historyRows(db)).toEqual([{ context: "Caladan", agentId: RUNNING, recordedAt: 5000, lastActive: 5000 }]);
  });

  test("an ended and a running agent session both come along, and the old context keeps both", () => {
    const db = scratchWithEnded();
    recordActive(db, { ...running(), tmsId: QUOTAS }, 4000);
    adopt(db, QUOTAS, SPICE, 5000, [running()]);
    expect(historyRows(db)).toEqual([
      { context: "Scratch", agentId: ENDED, recordedAt: 2000, lastActive: 3000 },
      { context: "Scratch", agentId: RUNNING, recordedAt: 4000, lastActive: 5000 },
      { context: "Spice quotas", agentId: ENDED, recordedAt: 5000, lastActive: null },
      { context: "Spice quotas", agentId: RUNNING, recordedAt: 5000, lastActive: 5000 },
    ]);
  });

  test("adopting into the context it is already in only moves the last active time of the running ones", () => {
    const db = scratchWithEnded();
    recordActive(db, { ...running(), tmsId: QUOTAS }, 4000);
    adopt(db, QUOTAS, ["Scratch"], 5000, [running()]);
    expect(historyRows(db)).toEqual([
      { context: "Scratch", agentId: ENDED, recordedAt: 2000, lastActive: 3000 },
      { context: "Scratch", agentId: RUNNING, recordedAt: 4000, lastActive: 5000 },
    ]);
  });

  test("coming back to a context keeps its rows' first recorded times", () => {
    const db = scratchWithEnded();
    adopt(db, QUOTAS, SPICE, 5000, []);
    adopt(db, QUOTAS, ["Scratch"], 6000, []);
    expect(rowsIn(db, "Scratch")).toEqual([{ context: "Scratch", agentId: ENDED, recordedAt: 2000, lastActive: 3000 }]);
  });

  test("agent sessions recorded for another session do not come along", () => {
    const db = scratchWithEnded();
    adopt(db, OTHER, SPICE, 5000, []);
    expect(rowsIn(db, "Spice quotas")).toEqual([]);
  });

  test("a running agent session last recorded in another session now belongs to this one", () => {
    const db = freshStore();
    adopt(db, OTHER, ["Scratch"], 1000);
    recordActive(db, { ...running(), tmsId: OTHER, sessionName: "scratch" }, 2000);
    adopt(db, QUOTAS, SPICE, 5000, [running()]);
    expect(agentRows(db).map((row) => row.tmsId)).toEqual([QUOTAS]);
    // The context it ran in before is not the one this session leaves, so it is not touched.
    expect(rowsIn(db, "Scratch")).toEqual([{ context: "Scratch", agentId: RUNNING, recordedAt: 2000, lastActive: 2000 }]);
  });
});

describe.skipIf(!hasTmux)("tms context adopt records context history", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-history-adopt");
  });
  afterAll(() => server.kill());

  /** A fresh session on the server whose pane runs `cat`, named `name` plus a counter. */
  let sessions = 0;
  const session = (name: string) => {
    const unique = `${name}-${++sessions}`;
    server.tmux("new-session", "-d", "-s", unique, "cat");
    return unique;
  };
  const paneOf = (name: string) => server.tmux("display-message", "-p", "-t", `=${name}:`, "#{pane_id}");
  const cwdOf = (name: string) => server.tmux("show-options", "-pqv", "-t", paneOf(name), "@agent_cwd");
  /** A `tms` from inside `name`, sharing the state and config of `admin`. */
  const from = (name: string, admin: Cli) =>
    cli(server, { session: name, env: { XDG_STATE_HOME: admin.stateHome, TMS_CONFIG_PATH: admin.configPath } });
  const storeOf = (tms: Cli) => join(tms.stateHome, "tms", "tms.db");
  const ok = async (ran: Promise<{ exitCode: number; stderr: string }>) => {
    const { exitCode, stderr } = await ran;
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  };
  const payload = (agentId: string, cwd = "/home/paul/sietch") =>
    JSON.stringify({ v: 1, mod: "0.1.0", session_id: agentId, config_dir: "/home/paul/.claude", cwd });
  /** An agent session running in `name`, as the tms mod reports one: started, then a state. */
  const runAgent = async (name: string, admin: Cli, agentId: string, cwd?: string) => {
    await ok(from(name, admin).withStdin(payload(agentId, cwd), "agent", "start"));
    await ok(from(name, admin).withStdin(payload(agentId, cwd), "agent", "status", "idle", "--source", "claude-mod"));
  };
  /** An agent session that started and ended in `name`. */
  const endAgent = async (name: string, admin: Cli, agentId: string) => {
    await ok(from(name, admin).withStdin(payload(agentId), "agent", "start"));
    await ok(from(name, admin).withStdin(payload(agentId), "agent", "end"));
    await ok(from(name, admin)("agent", "status", "clear"));
  };
  const entriesOf = async (admin: Cli, path: string): Promise<HistoryEntry[]> => {
    const ran = await admin("context", "history", path, "--json");
    expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: "" });
    return (JSON.parse(ran.stdout) as { entries: HistoryEntry[] }).entries;
  };

  describe("Scenario: A start keeps the directory on the pane", () => {
    test("a start sets @agent_cwd without creating the store, and a clear removes it", async () => {
      const name = session("scratch");
      const tms = cli(server, { session: name });
      await ok(tms.withStdin(payload(ENDED, "/home/paul/caladan"), "agent", "start"));
      expect(cwdOf(name)).toBe("/home/paul/caladan");
      expect(existsSync(storeOf(tms))).toBe(false);

      await ok(tms("agent", "status", "clear"));
      expect(cwdOf(name)).toBe("");
    });

    test("an end leaves @agent_cwd as it was", async () => {
      const name = session("scratch");
      const tms = cli(server, { session: name });
      await ok(tms.withStdin(payload(ENDED, "/home/paul/caladan"), "agent", "start"));
      await ok(tms.withStdin(payload(ENDED, "/home/paul/sietch"), "agent", "end"));
      expect(cwdOf(name)).toBe("/home/paul/caladan");
    });
  });

  describe("Scenario: A pane that only hooks report for is not recorded", () => {
    test("the adoption succeeds and the store holds no agent session", async () => {
      const admin = cli(server);
      const name = session("scratch");
      await ok(from(name, admin)("agent", "status", "running"));
      expect(server.tmux("show-options", "-pqv", "-t", paneOf(name), "@agent_state")).toBe("running");

      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", name));
      const db = openStore({ TMS_STATE_PATH: storeOf(admin) });
      try {
        expect(agentRows(db)).toEqual([]);
        expect(historyRows(db)).toEqual([]);
      } finally {
        db.close();
      }
    });
  });

  describe("Scenario: A session brings its past with it, and the old context keeps its mark", () => {
    test("both agent sessions are listed in the new context, marked as having run in Scratch, and still in Scratch", async () => {
      const admin = cli(server);
      const name = session("discover-quotas");
      await ok(admin("context", "adopt", "Scratch", "--session", name));
      await endAgent(name, admin, ENDED);
      await runAgent(name, admin, RUNNING);

      await ok(admin("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", name));
      const joined = await entriesOf(admin, "Atreides / Arrakis / Spice quotas");
      expect(joined.map((entry) => [entry.agentId, entry.pastContexts])).toEqual(
        expect.arrayContaining([
          [ENDED, [["Scratch"]]],
          [RUNNING, [["Scratch"]]],
        ]),
      );
      expect(joined).toHaveLength(2);

      const old = await entriesOf(admin, "Scratch");
      expect(old.map((entry) => entry.agentId).sort()).toEqual([ENDED, RUNNING].sort());
    });
  });

  describe("Scenario: Agent sessions running at adoption are recorded", () => {
    test("a running agent session of a session in no context is listed once it is adopted", async () => {
      const admin = cli(server);
      const name = session("scratch");
      await runAgent(name, admin, RUNNING, "/home/paul/caladan");
      // Nothing is recorded before the session is adopted: there is no store yet.
      expect(existsSync(storeOf(admin))).toBe(false);

      const before = Date.now();
      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", name));
      const after = Date.now();
      const [entry, ...rest] = await entriesOf(admin, "Atreides / Caladan");
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({
        agentId: RUNNING,
        directory: "/home/paul/caladan",
        configDir: "/home/paul/.claude",
        session: name,
        context: ["Atreides", "Caladan"],
        pastContexts: [],
      });
      const active = Date.parse(entry!.lastActive!);
      expect(active).toBeGreaterThanOrEqual(before);
      expect(active).toBeLessThanOrEqual(after);
    });

    test("without @agent_cwd, the directory is the pane's current path", async () => {
      const admin = cli(server);
      const name = session("scratch");
      await ok(from(name, admin).withStdin(payload(RUNNING), "agent", "status", "idle", "--source", "claude-mod"));
      expect(cwdOf(name)).toBe("");
      const path = server.tmux("display-message", "-p", "-t", paneOf(name), "#{pane_current_path}");

      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", name));
      const [entry] = await entriesOf(admin, "Atreides / Caladan");
      expect(entry).toMatchObject({ agentId: RUNNING, directory: path });
    });

    test("a marker left on a pane at a shell is stale and is not recorded", async () => {
      const admin = cli(server);
      const name = `scratch-${++sessions}`;
      server.tmux("new-session", "-d", "-s", name);
      await ok(from(name, admin).withStdin(payload(RUNNING), "agent", "status", "idle", "--source", "claude-mod"));

      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", name));
      expect(await entriesOf(admin, "Atreides / Caladan")).toEqual([]);
    });

    test("every agent pane of the session is recorded", async () => {
      const admin = cli(server);
      const name = session("scratch");
      await runAgent(name, admin, RUNNING);
      const second = server.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", `=${name}:`, "cat");
      const tms = cli(server, { env: { XDG_STATE_HOME: admin.stateHome, TMS_CONFIG_PATH: admin.configPath } });
      await ok(tms.withStdin(payload(ENDED), "agent", "status", "idle", "--source", "claude-mod", "--pane", second));

      await ok(admin("context", "adopt", "Atreides / Caladan", "--session", name));
      expect((await entriesOf(admin, "Atreides / Caladan")).map((entry) => entry.agentId).sort()).toEqual([ENDED, RUNNING].sort());
    });
  });
});
