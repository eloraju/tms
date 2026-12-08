import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MIGRATIONS, openStore } from "../src/store";
import { type Cli, cli, hasTmux, type Ran, type Server, startServer } from "./helpers/e2e";

const QUOTAS_ID = "11111111-1111-4111-8111-111111111111";
const CALADAN_ID = "22222222-2222-4222-8222-222222222222";

describe.skipIf(!hasTmux)("Scenario: A context keeps what it had before the rename", () => {
  let server: Server;
  let tms: Cli;
  let storePath: string;

  // Given a store written before this change, in which "Spice quotas" has the description
  // "Quota rules for the harvesters", with live sessions as members.
  beforeAll(() => {
    server = startServer("context-rename");
    server.tmux("new-session", "-d", "-s", "impl-quotas");
    server.tmux("new-session", "-d", "-s", "caladan-notes");
    server.tmux("new-session", "-d", "-s", "scratch");
    server.tmux("set-option", "-t", "=impl-quotas:", "@tms_id", QUOTAS_ID);
    server.tmux("set-option", "-t", "=caladan-notes:", "@tms_id", CALADAN_ID);

    tms = cli(server);
    storePath = join(tms.stateHome, "tms", "tms.db");
    const old = openStore({ XDG_STATE_HOME: tms.stateHome }, MIGRATIONS.slice(0, 2));
    try {
      old.run(`INSERT INTO contexts (id, parent_id, name, description, recorded_at) VALUES
        (1, NULL, 'Atreides', NULL, 100),
        (2, 1, 'Arrakis', NULL, 100),
        (3, 2, 'Spice quotas', 'Quota rules for the harvesters', 100),
        (4, 1, 'Caladan', NULL, 100)`);
      old.run(`INSERT INTO members (tms_id, context_id, adopted_at) VALUES
        ('${QUOTAS_ID}', 3, 100),
        ('${CALADAN_ID}', 4, 100)`);
      old.run(`INSERT INTO agent_sessions (agent_id, tms_id, session_name, directory, config_dir) VALUES
        ('agent-quotas', '${QUOTAS_ID}', 'impl-quotas', '/arrakis', '/config')`);
      old.run(`INSERT INTO context_history (context_id, agent_id, recorded_at, last_active) VALUES
        (3, 'agent-quotas', 100, NULL)`);
      expect(old.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    } finally {
      old.close();
    }
  });
  afterAll(() => server.kill());

  // When I list the contexts.
  let listed: Ran;
  beforeAll(async () => {
    listed = await tms("context", "list");
  });

  test('listing the contexts shows "Spice quotas" with the title, and every session under the context it was in', () => {
    expect(listed).toEqual({
      exitCode: 0,
      stdout: [
        "Atreides",
        "  Arrakis",
        "    Spice quotas — Quota rules for the harvesters",
        "      - impl-quotas",
        "  Caladan",
        "    - caladan-notes",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  test("the store was carried over to the newest schema version, with its members as they were", () => {
    const db = new Database(storePath, { readonly: true });
    try {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length });
      expect(db.query("SELECT tms_id, context_id, adopted_at FROM members ORDER BY context_id").all()).toEqual([
        { tms_id: QUOTAS_ID, context_id: 3, adopted_at: 100 },
        { tms_id: CALADAN_ID, context_id: 4, adopted_at: 100 },
      ]);
    } finally {
      db.close();
    }
  });

  test("its context history is still listed", async () => {
    const ran = await tms("context", "history", "Atreides / Arrakis / Spice quotas");
    expect(ran.exitCode).toBe(0);
    expect(ran.stderr).toBe("");
    expect(ran.stdout).toStartWith("Atreides / Arrakis / Spice quotas\n  agent-quotas  impl-quotas  ");
  });
});

describe.skipIf(!hasTmux)("Scenario: The old words are no longer understood", () => {
  let server: Server;
  let tms: Cli;

  // Given a context with the context key "Spice quotas", which has a title.
  beforeAll(async () => {
    server = startServer("context-rename-old-words");
    server.tmux("new-session", "-d", "-s", "impl-quotas");
    tms = cli(server);
    expect((await tms("context", "adopt", "Spice quotas", "--session", "impl-quotas")).exitCode).toBe(0);
    expect(await tms("context", "title", "Spice quotas", "Quota rules for the harvesters")).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
  });
  afterAll(() => server.kill());

  // When I run the command that used to set a description.
  let ran: Ran;
  let unknown: Ran;
  beforeAll(async () => {
    ran = await tms("context", "describe", "Spice quotas", "Rules for the spice harvest");
    unknown = await tms("context", "harvest", "Spice quotas", "Rules for the spice harvest");
  });

  test("it is refused the way any unknown command is: exit code 2, and the usage on stderr", () => {
    expect(ran.exitCode).toBe(2);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toContain('  tms context title "<path>" "<text>"\n');
    expect(ran.stderr).not.toContain("tms context describe");
    expect(ran).toEqual(unknown);
  });

  test("the context's title is unchanged", async () => {
    expect((await tms("context", "list")).stdout).toBe(
      ["Spice quotas — Quota rules for the harvesters", "  - impl-quotas", ""].join("\n"),
    );
  });
});

describe.skipIf(!hasTmux)("Scenario: I give a context a title", () => {
  let server: Server;
  let tms: Cli;
  let set: Ran;

  // Given a context with the context key "Spice quotas" inside "Atreides / Arrakis".
  beforeAll(async () => {
    server = startServer("context-rename-title");
    server.tmux("new-session", "-d", "-s", "impl-quotas");
    tms = cli(server);
    expect(
      (await tms("context", "adopt", "Atreides / Arrakis / Spice quotas", "--session", "impl-quotas")).exitCode,
    ).toBe(0);
    // When I set its title to "Quota rules for the harvesters" from the command line.
    set = await tms("context", "title", "Atreides / Arrakis / Spice quotas", "Quota rules for the harvesters");
  });
  afterAll(() => server.kill());

  test('the context list shows "Spice quotas" with the title "Quota rules for the harvesters"', async () => {
    expect(set).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const listed = await tms("context", "list");
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout.split("\n")).toContain("    Spice quotas — Quota rules for the harvesters");
  });

  test("the machine-readable list calls the two values the context key and the title", async () => {
    const listed = await tms("context", "list", "--json");
    expect(listed.exitCode).toBe(0);
    // As printed, and not only as parsed: these are the names a reader of the output sees.
    expect(listed.stdout).toContain('"contextKey": "Spice quotas"');
    expect(listed.stdout).toContain('"title": "Quota rules for the harvesters"');
    expect(listed.stdout).not.toContain('"description"');
    const quotas = JSON.parse(listed.stdout).contexts[0].contexts[0].contexts[0];
    expect(quotas).toMatchObject({
      contextKey: "Spice quotas",
      path: ["Atreides", "Arrakis", "Spice quotas"],
      title: "Quota rules for the harvesters",
    });
    // A member's name stays a name: it is a session's.
    expect(quotas.members.map((member: { name: string }) => member.name)).toEqual(["impl-quotas"]);
    // No context at any level has a field called name.
    expect(listed.stdout.match(/^ *"name":/gm)).toHaveLength(1);
    expect(Object.keys(quotas)).not.toContain("name");
  });
});
