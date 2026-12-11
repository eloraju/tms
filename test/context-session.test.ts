import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptSession, type Deps, Refused, releaseSession, usingStore } from "../src/context-session";
import { contextTree, renderTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, readContexts } from "../src/store/contexts";
import type { RunningAgentSession, SessionRef } from "../src/tmux";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
/** A path for a store of the test's own. Nothing is there until something creates it. */
const storeFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "tms-context-session-"));
  scratchDirs.push(dir);
  return join(dir, "tms.db");
};

const QUOTAS: SessionRow = { id: "$1", name: "impl-quotas", tmsId: "11111111-1111-4111-8111-111111111111" };
const SCRATCH: SessionRow = { id: "$2", name: "scratch", tmsId: "22222222-2222-4222-8222-222222222222" };
/** The session id of a session that is no longer live. */
const ENDED = "33333333-3333-4333-8333-333333333333";

interface Fake {
  deps: Deps;
  /** The tmux functions called, in order. */
  calls: string[];
}

/**
 * tmux functions of the test's own: `live` are the live sessions, each with its session id ("" for
 * none), and a session that is not among them has ended. Inside tmux, so that an empty list of
 * live sessions is known to be empty.
 */
function fake(
  path: string,
  live: readonly SessionRow[],
  running: readonly RunningAgentSession[] = [],
  env: NodeJS.ProcessEnv = { TMUX: "/tmp/tmux-test/default,1,0" },
): Fake {
  const calls: string[] = [];
  const byRef = (session: SessionRef) => live.find((row) => row.id === session.id);
  return {
    calls,
    deps: {
      env: { ...env, TMS_STATE_PATH: path },
      tmux: {
        ensureTmsId: async (name) => {
          calls.push("ensureTmsId");
          const row = live.find((r) => r.name === name);
          if (!row) throw new Error(`tmux: can't find session: ${name}`);
          return row.tmsId;
        },
        tmsIdOf: async (session) => {
          calls.push("tmsIdOf");
          return byRef(session)?.tmsId ?? null;
        },
        runningAgentSessionsIn: async (_sessionId, shells) => {
          calls.push(`runningAgentSessionsIn ${shells.join(",")}`);
          return [...running];
        },
        liveSessionsByTmsId: async () => {
          calls.push("liveSessionsByTmsId");
          return new Map(live.filter((row) => row.tmsId).map((row) => [row.tmsId, row]));
        },
      },
    },
  };
}

const ref = ({ id, name }: SessionRow): SessionRef => ({ id, name });
const inStore = <T>(path: string, read: (db: Database) => T): T => {
  const db = openStore({ TMS_STATE_PATH: path });
  try {
    return read(db);
  } finally {
    db.close();
  }
};
const rendered = (path: string, live: readonly SessionRow[]) =>
  inStore(path, (db) => {
    const rows = readContexts(db);
    return renderTree(contextTree(rows.contexts, rows.members, new Map(live.map((row) => [row.tmsId, row]))));
  });
const memberOf = (path: string, tmsId: string) =>
  inStore(path, (db) =>
    db
      .query<{ contextKey: string }, [string]>(
        "SELECT c.context_key AS contextKey FROM members m JOIN contexts c ON c.id = m.context_id WHERE m.tms_id = ?",
      )
      .get(tmsId),
  )?.contextKey;

/** Everything a command would use to print or to end the process, watched for one test. */
function watchTerminal() {
  const spies = [
    spyOn(process, "exit").mockImplementation((() => undefined) as never),
    spyOn(console, "log").mockImplementation(() => undefined),
    spyOn(console, "error").mockImplementation(() => undefined),
    spyOn(process.stdout, "write").mockImplementation(() => true),
    spyOn(process.stderr, "write").mockImplementation(() => true),
  ];
  return {
    used: () => spies.reduce((n, spy) => n + spy.mock.calls.length, 0),
    restore: () => spies.forEach((spy) => spy.mockRestore()),
  };
}

describe("Scenario: Adopting through the function does what the command does", () => {
  test('the store holds the session as a member of "Atreides / Arrakis", with the missing levels created', async () => {
    const path = storeFile();
    await adoptSession(ref(QUOTAS), ["Atreides", "Arrakis"], [], fake(path, [QUOTAS]).deps);
    expect(rendered(path, [QUOTAS])).toBe("Atreides\n  Arrakis\n    - impl-quotas\n");
  });

  test("the membership of a session that is no longer live is gone from the store", async () => {
    const path = storeFile();
    inStore(path, (db) => adopt(db, ENDED, ["Harkonnen"], 100));
    await adoptSession(ref(QUOTAS), ["Atreides", "Arrakis"], [], fake(path, [QUOTAS]).deps);
    expect(memberOf(path, ENDED)).toBeUndefined();
    expect(memberOf(path, QUOTAS.tmsId)).toBe("Arrakis");
  });

  test("a session that was a member elsewhere moves", async () => {
    const path = storeFile();
    inStore(path, (db) => adopt(db, QUOTAS.tmsId, ["Harkonnen"], 100));
    await adoptSession(ref(QUOTAS), ["Atreides"], [], fake(path, [QUOTAS]).deps);
    expect(memberOf(path, QUOTAS.tmsId)).toBe("Atreides");
  });

  test("the session id and the agent sessions are read before the live sessions, as the command reads them", async () => {
    const { deps, calls } = fake(storeFile(), [QUOTAS]);
    await adoptSession(ref(QUOTAS), ["Atreides"], ["zsh", "fish"], deps);
    expect(calls).toEqual(["ensureTmsId", "runningAgentSessionsIn zsh,fish", "liveSessionsByTmsId"]);
  });

  test("the agent sessions running in the session are recorded in the context history", async () => {
    const path = storeFile();
    const running = [{ agentId: "agent-1", directory: "/srv/arrakis", configDir: "" }];
    await adoptSession(ref(QUOTAS), ["Atreides"], [], fake(path, [QUOTAS], running).deps);
    const { readHistory } = await import("../src/store/history");
    const history = inStore(path, readHistory);
    expect(JSON.stringify(history)).toContain("agent-1");
    expect(JSON.stringify(history)).toContain("impl-quotas");
  });

  test("an error of tmux that is not a refusal propagates as it is", async () => {
    const path = storeFile();
    const error = await adoptSession(ref(SCRATCH), ["Atreides"], [], fake(path, [QUOTAS]).deps).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(Refused);
    expect(existsSync(path)).toBe(false);
  });
});

describe("Scenario: A problem is thrown, not printed", () => {
  let terminal: ReturnType<typeof watchTerminal>;
  beforeEach(() => {
    terminal = watchTerminal();
  });
  afterEach(() => terminal.restore());

  test("releasing a session that has ended throws Refused with the command's message", async () => {
    const path = storeFile();
    const error = await releaseSession(ref(SCRATCH), fake(path, [QUOTAS]).deps).catch((e) => e);
    const used = terminal.used();
    terminal.restore();
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe('no session "scratch"');
    // The process is still running, since this line runs, and nothing asked it to end or to print.
    expect(used).toBe(0);
  });

  test("live sessions that cannot be read throw Refused with the error's message, and the store is not opened", async () => {
    const path = storeFile();
    const { deps } = fake(path, [QUOTAS]);
    deps.tmux.liveSessionsByTmsId = async () => {
      throw new Error('two sessions share the session id "x": "a" and "b"');
    };
    const error = await adoptSession(ref(QUOTAS), ["Atreides"], [], deps).catch((e) => e);
    const used = terminal.used();
    terminal.restore();
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe('two sessions share the session id "x": "a" and "b"');
    expect(existsSync(path)).toBe(false);
    expect(used).toBe(0);
  });

  test("a Refused thrown by use passes through, and the store is as it was", async () => {
    const path = storeFile();
    inStore(path, (db) => adopt(db, ENDED, ["Harkonnen"], 100));
    const refused = new Refused('no context "Nope"');
    const error = await usingStore(
      { create: false },
      () => {
        throw refused;
      },
      fake(path, [QUOTAS]).deps,
    ).catch((e) => e);
    const used = terminal.used();
    terminal.restore();
    expect(error).toBe(refused);
    // The drop of the ended membership ran in one transaction with use, so it is undone too.
    expect(memberOf(path, ENDED)).toBe("Harkonnen");
    expect(used).toBe(0);
  });
});

describe("Scenario: Releasing never creates the store", () => {
  test("a session with no session id returns without opening the store", async () => {
    const path = storeFile();
    const { deps, calls } = fake(path, [{ ...SCRATCH, tmsId: "" }]);
    await releaseSession(ref(SCRATCH), deps);
    expect(existsSync(path)).toBe(false);
    // The live sessions are read only on the way to the store.
    expect(calls).toEqual(["tmsIdOf"]);
  });

  test("a session with a session id and no store leaves the store missing", async () => {
    const path = storeFile();
    await releaseSession(ref(SCRATCH), fake(path, [SCRATCH]).deps);
    expect(existsSync(path)).toBe(false);
  });
});

describe("releaseSession", () => {
  test("a member is taken out of its context, and the other members stay", async () => {
    const path = storeFile();
    inStore(path, (db) => {
      adopt(db, SCRATCH.tmsId, ["Atreides"], 100);
      adopt(db, QUOTAS.tmsId, ["Atreides"], 100);
    });
    await releaseSession(ref(SCRATCH), fake(path, [SCRATCH, QUOTAS]).deps);
    expect(memberOf(path, SCRATCH.tmsId)).toBeUndefined();
    expect(memberOf(path, QUOTAS.tmsId)).toBe("Atreides");
  });
});

describe("usingStore", () => {
  test("without create, a missing store stays missing, use does not run, and the live sessions are returned", async () => {
    const path = storeFile();
    let ran = false;
    const { result, live } = await usingStore(
      { create: false },
      () => {
        ran = true;
      },
      fake(path, [QUOTAS]).deps,
    );
    expect(ran).toBe(false);
    expect(result).toBeUndefined();
    expect([...live.keys()]).toEqual([QUOTAS.tmsId]);
    expect(existsSync(path)).toBe(false);
  });

  test("with create, the store is created and use's result is returned", async () => {
    const path = storeFile();
    const { result } = await usingStore({ create: true }, () => "ran", fake(path, [QUOTAS]).deps);
    expect(result).toBe("ran");
    expect(existsSync(path)).toBe(true);
  });

  test("with no tmux server outside tmux, the live sessions are unknown and no membership is dropped", async () => {
    const path = storeFile();
    inStore(path, (db) => adopt(db, ENDED, ["Harkonnen"], 100));
    const { deps } = fake(path, [], [], {});
    deps.tmux.liveSessionsByTmsId = async () => {
      throw new Error("no server running on /tmp/tmux-test/default");
    };
    const { live } = await usingStore({ create: false }, () => null, deps);
    expect(live.size).toBe(0);
    expect(memberOf(path, ENDED)).toBe("Harkonnen");
  });

  test("with no tmux server inside tmux, every session has ended and the memberships are dropped", async () => {
    const path = storeFile();
    inStore(path, (db) => adopt(db, ENDED, ["Harkonnen"], 100));
    const { deps } = fake(path, []);
    deps.tmux.liveSessionsByTmsId = async () => {
      throw new Error("no server running on /tmp/tmux-test/default");
    };
    await usingStore({ create: false }, () => null, deps);
    expect(memberOf(path, ENDED)).toBeUndefined();
  });
});
