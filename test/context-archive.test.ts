import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refuse, withStore } from "../src/commands/context";
import { type ContextNode, contextTree } from "../src/contexts";
import type { SessionRow } from "../src/session-id";
import { openStore } from "../src/store";
import { adopt, dropEndedMembers, endedMembers, readContexts } from "../src/store/contexts";
import { cli, ENTRY, hasTmux, type Server, startServer } from "./helpers/e2e";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "tms-archive-"));
  scratchDirs.push(dir);
  return dir;
}
const freshStore = (): Database => openStore({ TMS_STATE_PATH: join(scratch(), "tms.db") });

const QUOTAS = "11111111-1111-4111-8111-111111111111";
const CALADAN = "22222222-2222-4222-8222-222222222222";
const REVIEW = "33333333-3333-4333-8333-333333333333";

const live = (...ids: string[]) =>
  new Map<string, SessionRow>(ids.map((tmsId, i) => [tmsId, { id: `$${i + 1}`, name: `session-${i + 1}`, tmsId }]));
const memberCount = (db: Database) => db.query<{ n: number }, []>("SELECT count(*) AS n FROM members").get()!.n;
const contextCount = (db: Database) => db.query<{ n: number }, []>("SELECT count(*) AS n FROM contexts").get()!.n;
const recordedAt = (db: Database) =>
  db.query<{ name: string; recordedAt: number }, []>("SELECT context_key AS name, recorded_at AS recordedAt FROM contexts").all();

/** Every context in the tree by its path, e.g. "Atreides/Arrakis", and whether it is archived. */
function archivedByPath(tree: readonly ContextNode[]): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const walk = (node: ContextNode) => {
    out[node.path.join("/")] = node.archived;
    node.contexts.forEach(walk);
  };
  tree.forEach(walk);
  return out;
}

/** What a context command does before its verb: drop ended members, then build the tree. */
function dropAndBuild(db: Database, sessions: Map<string, SessionRow>, seenAt = 1001) {
  dropEndedMembers(db, sessions.keys(), seenAt);
  const rows = readContexts(db);
  return contextTree(rows.contexts, rows.members, sessions);
}

describe("Scenario: An ended session's membership is dropped", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 100);
  adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
  const tree = dropAndBuild(db, live(QUOTAS));

  test("the store holds one member row", () => {
    expect(memberCount(db)).toBe(1);
    expect(readContexts(db).members.map((row) => row.tmsId)).toEqual([QUOTAS]);
  });

  test('"Caladan" is archived, and "Atreides", "Arrakis" and "Spice quotas" are not', () => {
    expect(archivedByPath(tree)).toEqual({
      Atreides: false,
      "Atreides/Arrakis": false,
      "Atreides/Arrakis/Spice quotas": false,
      "Atreides/Caladan": true,
    });
  });

  test("dropping a membership does not change when any context was recorded", () => {
    expect(recordedAt(db).every((row) => row.recordedAt === 100)).toBe(true);
  });

  test("a member adopted after the live sessions were read is kept, since its id may be newer than the read", () => {
    const db = freshStore();
    adopt(db, REVIEW, ["Atreides"], 2000);
    expect(dropEndedMembers(db, [], 1000)).toBe(0);
    expect(memberCount(db)).toBe(1);
  });

  test("so is one adopted in the same millisecond as the read; one adopted before it is dropped", () => {
    const db = freshStore();
    adopt(db, REVIEW, ["Atreides"], 2000);
    expect(endedMembers(db, [], 2000)).toBe(0);
    expect(dropEndedMembers(db, [], 2000)).toBe(0);
    expect(endedMembers(db, [], 2001)).toBe(1);
    expect(dropEndedMembers(db, [], 2001)).toBe(1);
    expect(memberCount(db)).toBe(0);
  });
});

describe("Scenario: A parent is archived only when nothing under it has a member", () => {
  const db = freshStore();
  adopt(db, QUOTAS, ["Atreides", "Arrakis", "Spice quotas"], 100);
  const tree = dropAndBuild(db, live());

  test('"Spice quotas", "Arrakis" and "Atreides" are all archived', () => {
    expect(archivedByPath(tree)).toEqual({
      Atreides: true,
      "Atreides/Arrakis": true,
      "Atreides/Arrakis/Spice quotas": true,
    });
  });

  test("all three contexts still exist", () => {
    expect(memberCount(db)).toBe(0);
    expect(contextCount(db)).toBe(3);
  });
});

describe.skipIf(!hasTmux)("tms context, with sessions that end", () => {
  let server: Server;

  beforeAll(() => {
    server = startServer("context-archive");
    for (const name of ["plan-quotas", "review-quotas"]) server.tmux("new-session", "-d", "-s", name);
  });
  afterAll(() => server.kill());

  describe("Scenario: Adopting another session, and adopting again moves it", () => {
    test('"review-quotas" is a member of "Spice quotas" and of no other context, and "Caladan" is archived', async () => {
      const tms = cli(server, { session: "plan-quotas" });
      expect((await tms("context", "adopt", "Atreides / Caladan", "--session", "review-quotas")).exitCode).toBe(0);
      const moved = await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "review-quotas");
      expect(moved).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await tms("context", "list")).stdout).toBe(
        ["Atreides", "  Arrakis", "    Spice quotas", "      - review-quotas", "  Caladan (archived)", ""].join("\n"),
      );
    });
  });

  test("a session that ended is dropped from the store by the next context command", async () => {
    server.tmux("new-session", "-d", "-s", "impl-quotas");
    const tms = cli(server);
    expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
    server.tmux("kill-session", "-t", "=impl-quotas:");
    expect((await tms("context", "list")).stdout).toBe("Atreides (archived)\n  Arrakis (archived)\n");
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      expect(memberCount(db)).toBe(0);
      expect(contextCount(db)).toBe(2);
    } finally {
      db.close();
    }
  });

  test("an archived context comes back when a session is adopted into it again", async () => {
    server.tmux("new-session", "-d", "-s", "impl-quotas-2");
    const tms = cli(server);
    expect((await tms("context", "adopt", "Atreides", "--session", "impl-quotas-2")).exitCode).toBe(0);
    server.tmux("kill-session", "-t", "=impl-quotas-2:");
    expect((await tms("context", "list")).stdout).toBe("Atreides (archived)\n");
    server.tmux("new-session", "-d", "-s", "impl-quotas-3");
    expect((await tms("context", "adopt", "Atreides", "--session", "impl-quotas-3")).exitCode).toBe(0);
    expect((await tms("context", "list")).stdout).toBe("Atreides\n  - impl-quotas-3\n");
  });
});

describe.skipIf(!hasTmux)("withStore", () => {
  let server: Server;
  const saved = { TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE, TMS_STATE_PATH: process.env.TMS_STATE_PATH };
  let statePath: string;

  beforeAll(() => {
    server = startServer("context-archive-refuse");
    server.tmux("new-session", "-d", "-s", "plan-quotas");
    statePath = join(scratch(), "tms.db");
    Object.assign(process.env, { TMUX: `${server.socket()},0,0`, TMUX_PANE: "", TMS_STATE_PATH: statePath });
  });
  afterAll(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.kill();
  });

  /** A store with one member whose session has ended, and the number of member rows after `run`. */
  async function membersAfter(run: () => Promise<unknown>): Promise<number> {
    rmSync(statePath, { force: true });
    const db = openStore({ TMS_STATE_PATH: statePath });
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    db.close();
    await run();
    const after = openStore({ TMS_STATE_PATH: statePath });
    try {
      return memberCount(after);
    } finally {
      after.close();
    }
  }

  test("a command that goes ahead saves the dropped memberships", async () => {
    expect(await membersAfter(() => withStore({ create: false }, () => null))).toBe(0);
  });

  test("a command that throws leaves the ended members in place", async () => {
    const run = () =>
      withStore({ create: false }, () => {
        throw new Error("boom");
      });
    expect(await membersAfter(() => run().catch(() => undefined))).toBe(1);
  });

  test("a refused command exits 1 with its message and leaves the ended members in place", async () => {
    const exit = spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const run = () => withStore({ create: false }, () => refuse('no context "Nope"'));
      expect(await membersAfter(() => run().catch((e: Error) => expect(e.message).toBe("exit 1")))).toBe(1);
      expect(error).toHaveBeenCalledWith('tms: no context "Nope"');
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });
});

describe.skipIf(!hasTmux)("Scenario: The caller's tmux server is gone", () => {
  test('"tms context list" exits 0, every context is shown as archived, and the store holds no member rows', async () => {
    const dir = scratch();
    const statePath = join(dir, "tms.db");
    const server = startServer("context-archive-gone");
    let socket: string;
    try {
      server.tmux("new-session", "-d", "-s", "impl-quotas");
      server.tmux("new-session", "-d", "-s", "review-quotas");
      socket = server.socket();
      const tms = cli(server, { env: { TMS_STATE_PATH: statePath } });
      expect((await tms("context", "adopt", "Atreides / Arrakis", "--session", "impl-quotas")).exitCode).toBe(0);
      expect((await tms("context", "adopt", "Atreides / Caladan", "--session", "review-quotas")).exitCode).toBe(0);
    } finally {
      // Stops the server and removes its socket, as a tmux server restart would.
      server.kill();
    }

    const ran = Bun.spawnSync([process.execPath, ENTRY, "context", "list"], {
      env: { ...process.env, TMS_STATE_PATH: statePath, TMUX: `${socket},0,0`, TMUX_PANE: "" },
    });
    expect(ran.stderr.toString()).toBe("");
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout.toString()).toBe(
      ["Atreides (archived)", "  Arrakis (archived)", "  Caladan (archived)", ""].join("\n"),
    );
    const db = openStore({ TMS_STATE_PATH: statePath });
    try {
      expect(memberCount(db)).toBe(0);
      expect(contextCount(db)).toBe(3);
    } finally {
      db.close();
    }
  });
});

describe("Without tmux, nothing says the sessions ended", () => {
  test("with no tmux on the PATH, nothing says the sessions ended, so no membership is dropped", () => {
    const dir = scratch();
    const statePath = join(dir, "tms.db");
    const db = openStore({ TMS_STATE_PATH: statePath });
    adopt(db, QUOTAS, ["Atreides"], 100);
    db.close();
    const ran = Bun.spawnSync([process.execPath, ENTRY, "context", "list"], {
      env: { ...process.env, TMS_STATE_PATH: statePath, PATH: join(dir, "no-bin"), TMUX: "", TMUX_PANE: "" },
    });
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout.toString()).toBe("Atreides (archived)\n");
    const after = openStore({ TMS_STATE_PATH: statePath });
    try {
      expect(memberCount(after)).toBe(1);
    } finally {
      after.close();
    }
  });
});

describe.skipIf(!hasTmux)("Scenario: Outside tmux, with no server on the default socket", () => {
  test('"tms context list" exits 0, every context is shown as archived, and the member rows are still in the store', () => {
    const dir = scratch();
    const statePath = join(dir, "tms.db");
    const db = openStore({ TMS_STATE_PATH: statePath });
    adopt(db, QUOTAS, ["Atreides", "Arrakis"], 100);
    adopt(db, CALADAN, ["Atreides", "Caladan"], 100);
    db.close();
    // The default socket lives under $TMUX_TMPDIR; an empty one has no server.
    const ran = Bun.spawnSync([process.execPath, ENTRY, "context", "list"], {
      env: { ...process.env, TMS_STATE_PATH: statePath, TMUX_TMPDIR: dir, TMUX: "", TMUX_PANE: "" },
    });
    expect(ran.stderr.toString()).toBe("");
    expect(ran.exitCode).toBe(0);
    expect(ran.stdout.toString()).toBe(
      ["Atreides (archived)", "  Arrakis (archived)", "  Caladan (archived)", ""].join("\n"),
    );
    const after = openStore({ TMS_STATE_PATH: statePath });
    try {
      expect(memberCount(after)).toBe(2);
    } finally {
      after.close();
    }
  });
});

describe.skipIf(!hasTmux)("Scenario: A shared id stops the command before it changes anything", () => {
  let server: Server;
  let tms: ReturnType<typeof cli>;
  const ENDED = "44444444-4444-4444-8444-444444444444";

  beforeAll(() => {
    server = startServer("context-archive-shared");
    for (const name of ["impl-quotas", "impl-copy", "scratch"]) server.tmux("new-session", "-d", "-s", name);
    for (const name of ["impl-quotas", "impl-copy"]) server.tmux("set-option", "-t", `=${name}:`, "@tms_id", QUOTAS);
    tms = cli(server);
    // A member whose session has ended: any command that went ahead would drop it.
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      adopt(db, ENDED, ["Atreides", "Caladan"], 100);
    } finally {
      db.close();
    }
  });
  afterAll(() => server.kill());

  const members = () => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return readContexts(db).members.map((row) => row.tmsId);
    } finally {
      db.close();
    }
  };

  for (const args of [["list"], ["list", "--json"], ["adopt", "Atreides", "--session", "scratch"]]) {
    test(`"tms context ${args.join(" ")}" exits 1 naming both sessions, and no member row was dropped`, async () => {
      const ran = await tms("context", ...args);
      expect(ran.exitCode).toBe(1);
      expect(ran.stdout).toBe("");
      expect(ran.stderr).toContain(`"impl-copy", "impl-quotas" share @tms_id ${QUOTAS}`);
      expect(members()).toEqual([ENDED]);
    });
  }
});
