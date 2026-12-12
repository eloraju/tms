import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config";
import { openStore } from "../src/store";
import { NOTHING_REMEMBERED, remember } from "../src/store/picker";
import type { Snapshot } from "../src/tmux";
import { inOrder, read, readStore, type Sources, type Wanted } from "../src/tui";
import { session } from "./fixtures";

const snapshot: Sources["snapshot"] = async (): Promise<Snapshot> => ({
  sessions: [session("impl-quotas", 100, { tmsId: "id-quotas" }), session("scratch", 50, { tmsId: "id-scratch" })],
  current: null,
  status: "",
});

/** A store that holds a context for "impl-quotas", and counts how often its contexts are read. */
function store() {
  let reads = 0;
  const read: Sources["store"] = async (wanted) => {
    if (wanted.contexts) reads++;
    return {
      paths: wanted.contexts
        ? { pathOf: new Map([["id-quotas", ["Atreides", "Arrakis"]]]), titles: new Map(), contexts: new Set(["Atreides", "Atreides/Arrakis"]) }
        : { pathOf: new Map(), titles: new Map(), contexts: new Set<string>() },
      remembered: { preview: false, scope: [] },
      problem: null,
    };
  };
  return { store: read, reads: () => reads };
}

const config = (views: string[]) => parseConfig(JSON.stringify({ views }), "").config;

describe("the picker's data", () => {
  test("without the contexts view, no contexts are read", async () => {
    const s = store();
    const { data, problem } = await read(config(["sessions"]), { snapshot, store: s.store });
    expect(s.reads()).toBe(0);
    expect(problem).toBeNull();
    expect(data.sessions.map((x) => x.context)).toEqual([[], []]);
  });

  test("with the contexts view, the store gives each session its path", async () => {
    const s = store();
    const { data } = await read(config(["contexts", "sessions"]), { snapshot, store: s.store });
    expect(s.reads()).toBe(1);
    expect(data.sessions.map((x) => x.context)).toEqual([["Atreides", "Arrakis"], []]);
  });

  describe("Scenario: The picker's data carries no folder", () => {
    let spawns: ReturnType<typeof spyOn>[] = [];
    beforeEach(() => (spawns = [spyOn(Bun, "spawn"), spyOn(Bun, "spawnSync")]));
    afterEach(() => spawns.forEach((spy) => spy.mockRestore()));

    test("a session whose pane is in a git repository carries its context and no folder", async () => {
      // This test runs in the project's own checkout, which is a git repository.
      const inRepo: Sources["snapshot"] = async () => ({
        sessions: [session("impl-quotas", 100, { tmsId: "id-quotas", path: process.cwd() })],
        current: null,
        status: "",
      });
      const { data } = await read(config(["contexts", "sessions"]), { snapshot: inRepo, store: store().store });
      for (const spy of spawns) expect(spy).not.toHaveBeenCalled();
      expect(data.sessions[0]!.context).toEqual(["Atreides", "Arrakis"]);
      expect(data.sessions[0]).not.toHaveProperty("group");
    });
  });
});

describe("what the picker remembers, read with its data", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  /** A store path in a directory of its own, with no store in it yet. */
  const storeAt = () => {
    const dir = mkdtempSync(join(tmpdir(), "tms-picker-data-"));
    dirs.push(dir);
    return join(dir, "state", "tms.db");
  };
  /** The real store, read from `path`. */
  const sources = (path: string): Sources => ({ snapshot, store: (wanted) => readStore(wanted, { TMS_STATE_PATH: path }) });

  test("Scenario: Opening the picker creates no store", async () => {
    const path = storeAt();
    const { remembered, problem } = await read(config(["contexts", "sessions"]), sources(path));
    expect(remembered).toEqual(NOTHING_REMEMBERED);
    expect(problem).toBeNull();
    expect(existsSync(path)).toBe(false);
  });

  test("Scenario: The store is read without the contexts view", async () => {
    const path = storeAt();
    const db = openStore({ TMS_STATE_PATH: path });
    try {
      db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (1, NULL, 'Atreides', 0)");
      db.run("INSERT INTO members (tms_id, context_id, adopted_at) VALUES ('id-quotas', 1, 0)");
      remember(db, { preview: true });
    } finally {
      db.close();
    }
    const asked: Wanted[] = [];
    const counting: Sources = {
      snapshot,
      store: (wanted) => {
        asked.push(wanted);
        return readStore(wanted, { TMS_STATE_PATH: path });
      },
    };
    const { data, remembered } = await read(config(["sessions"]), counting);
    expect(remembered).toEqual({ preview: true, scope: [] });
    expect(asked).toEqual([{ contexts: false, remembered: true }]);
    expect(data.sessions.map((x) => x.context)).toEqual([[], []]);
  });

  test("with the contexts view, contexts and what is remembered come from the same store", async () => {
    const path = storeAt();
    const db = openStore({ TMS_STATE_PATH: path });
    try {
      db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (1, NULL, 'Atreides', 0)");
      db.run("INSERT INTO members (tms_id, context_id, adopted_at) VALUES ('id-quotas', 1, 0)");
      remember(db, { preview: true });
    } finally {
      db.close();
    }
    const { data, remembered } = await read(config(["contexts", "sessions"]), sources(path));
    expect(remembered).toEqual({ preview: true, scope: [] });
    expect(data.sessions.map((x) => x.context)).toEqual([["Atreides"], []]);
  });

  describe("Scenario: The picker's data holds every context, archived ones too", () => {
    test('given a store where "Atreides / Arrakis" has a member row and "Atreides / Giedi" has none, its contexts hold all three', async () => {
      const path = storeAt();
      const db = openStore({ TMS_STATE_PATH: path });
      try {
        db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (1, NULL, 'Atreides', 0)");
        db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (2, 1, 'Arrakis', 0)");
        db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (3, 1, 'Giedi', 0)");
        db.run("INSERT INTO members (tms_id, context_id, adopted_at) VALUES ('id-quotas', 2, 0)");
      } finally {
        db.close();
      }
      const { data } = await read(config(["contexts", "sessions"]), sources(path));
      expect([...data.contexts].toSorted()).toEqual(["Atreides", "Atreides/Arrakis", "Atreides/Giedi"]);
    });

    test("given no store, its contexts are empty", async () => {
      const { data } = await read(config(["contexts", "sessions"]), sources(storeAt()));
      expect(data.contexts).toEqual(new Set());
    });
  });

  test("a reload leaves what is remembered unread, and without the contexts view does not open the store", async () => {
    const asked: Wanted[] = [];
    const s = store();
    const counting: Sources = {
      snapshot,
      store: (wanted) => {
        asked.push(wanted);
        return s.store(wanted);
      },
    };
    const { remembered } = await read(config(["sessions"]), counting, { remembered: false });
    expect(asked).toEqual([{ contexts: false, remembered: false }]);
    expect(remembered).toEqual(NOTHING_REMEMBERED);
    // The real store, asked for nothing, does not look for the file.
    const path = storeAt();
    expect(await readStore({ contexts: false, remembered: false }, { TMS_STATE_PATH: path })).toEqual({
      paths: { pathOf: new Map(), titles: new Map(), contexts: new Set() },
      remembered: NOTHING_REMEMBERED,
      problem: null,
    });
  });

  describe("Scenario: The picker's data names archived contexts", () => {
    test('its contexts hold "Atreides", "Atreides/Arrakis", "Fremen" and "Fremen/Arrakis"', async () => {
      const path = storeAt();
      const db = openStore({ TMS_STATE_PATH: path });
      try {
        // "impl-quotas" in "Atreides / Arrakis"; "Fremen / Arrakis" has no member, so it is archived.
        db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (1, NULL, 'Atreides', 0)");
        db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (2, 1, 'Arrakis', 0)");
        db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (3, NULL, 'Fremen', 0)");
        db.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (4, 3, 'Arrakis', 0)");
        db.run("INSERT INTO members (tms_id, context_id, adopted_at) VALUES ('id-quotas', 2, 0)");
      } finally {
        db.close();
      }
      const { data } = await read(config(["contexts", "sessions"]), sources(path));
      expect([...data.contexts].toSorted()).toEqual(["Atreides", "Atreides/Arrakis", "Fremen", "Fremen/Arrakis"]);
      expect(data.sessions.map((x) => x.context)).toEqual([["Atreides", "Arrakis"], []]);
    });

    test("with no store they are empty", async () => {
      const path = storeAt();
      const { data } = await read(config(["contexts", "sessions"]), sources(path));
      expect(existsSync(path)).toBe(false);
      expect(data.contexts.size).toBe(0);
    });

    test("without the contexts view they are empty", async () => {
      const { data } = await read(config(["sessions"]), { snapshot, store: store().store });
      expect(data.contexts.size).toBe(0);
    });
  });

  test("a store that cannot be opened: the defaults, and contexts not shown only when asked for", async () => {
    const path = storeAt();
    const db = openStore({ TMS_STATE_PATH: path });
    try {
      remember(db, { preview: true });
      db.run("PRAGMA user_version = 99");
    } finally {
      db.close();
    }
    const withContexts = await read(config(["contexts", "sessions"]), sources(path));
    expect(withContexts.remembered).toEqual(NOTHING_REMEMBERED);
    expect(withContexts.problem).toMatch(/^contexts not shown: tms is older than its store/);
    const without = await read(config(["sessions"]), sources(path));
    expect(without.remembered).toEqual(NOTHING_REMEMBERED);
    expect(without.problem).toBeNull();
  });
});

describe("the picker's writes", () => {
  test("each runs after the one before has settled, a failure included, and settled waits for all", async () => {
    const done: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const writes = inOrder(async (value: string) => {
      if (value === "first") await held;
      if (value === "second") throw new Error("SQLITE_BUSY");
      done.push(value);
    });
    const first = writes.write("first");
    const second = writes.write("second");
    const third = writes.write("third");
    let settled = false;
    const all = writes.settled().then(() => (settled = true));
    await Bun.sleep(10);
    expect(done).toEqual([]);
    expect(settled).toBe(false);
    release();
    await first;
    await expect(second).rejects.toThrow("SQLITE_BUSY");
    await third;
    await all;
    expect(done).toEqual(["first", "third"]);
    expect(settled).toBe(true);
  });
});
