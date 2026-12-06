import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  indexByTmsId,
  newTmsId,
  ownIdArgs,
  parseOwnIdOption,
  parseOwnIds,
  parseSessionOptions,
  type SessionRow,
  sharedIdMessage,
} from "../src/session-id";
import type { Session } from "../src/tmux";
import { hasTmux, type Server, startServer } from "./helpers/e2e";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newTmsId", () => {
  test("is a fresh UUID each time", () => {
    const [a, b] = [newTmsId(), newTmsId()];
    expect(a).toMatch(UUID);
    expect(b).toMatch(UUID);
    expect(a).not.toBe(b);
  });
});

describe("indexByTmsId", () => {
  const row = (id: string, name: string, tmsId: string): SessionRow => ({ id, name, tmsId });

  test("maps each id to its session and leaves out sessions without one", () => {
    const { sessions, shared } = indexByTmsId([
      row("$1", "impl-quotas", "aaa"),
      row("$2", "scratch", ""),
      row("$3", "plan-quotas", "bbb"),
    ]);
    expect([...sessions]).toEqual([
      ["aaa", row("$1", "impl-quotas", "aaa")],
      ["bbb", row("$3", "plan-quotas", "bbb")],
    ]);
    expect(shared.size).toBe(0);
  });

  test("an id that several sessions carry is reported with all of them, and kept out of the map", () => {
    const { sessions, shared } = indexByTmsId([
      row("$1", "impl-quotas", "aaa"),
      row("$2", "impl-quotas-copy", "aaa"),
      row("$3", "plan-quotas", "bbb"),
    ]);
    expect([...sessions.keys()]).toEqual(["bbb"]);
    expect([...shared]).toEqual([["aaa", [row("$1", "impl-quotas", "aaa"), row("$2", "impl-quotas-copy", "aaa")]]]);
  });

  test("the message names every session that shares an id and says how to fix it", () => {
    const message = sharedIdMessage(new Map([["aaa", [row("$1", "arrakis", "aaa"), row("$2", "giedi", "aaa")]]]));
    expect(message).toContain('"arrakis"');
    expect(message).toContain('"giedi"');
    expect(message).toContain("tmux set-option -u -t '=giedi:' @tms_id");
    expect(message).toContain("@tms_id");
  });

  test("the fix command quotes a name with a single quote for the shell", () => {
    const message = sharedIdMessage(new Map([["aaa", [row("$1", "arrakis", "aaa"), row("$2", "paul's", "aaa")]]]));
    expect(message).toContain(`tmux set-option -u -t '=paul'\\''s:' @tms_id`);
  });
});

describe("own ids", () => {
  test("one marker and one show-options per session, in one tmux call", () => {
    expect(ownIdArgs(["$1", "$4"])).toEqual([
      "display-message", "-p", "$1", ";", "show-options", "-qv", "-t", "$1", "@tms_id",
      ";", "display-message", "-p", "$4", ";", "show-options", "-qv", "-t", "$4", "@tms_id",
    ]);
  });

  test("a value follows its session's marker; a session without one has no line", () => {
    expect([...parseOwnIds("$1\naaa\n$2\n$4\nbbb\n")]).toEqual([
      ["$1", "aaa"],
      ["$4", "bbb"],
    ]);
  });
});

describe("the id in a session's show-options output", () => {
  const id = "11111111-2222-4333-8444-555555555555";

  test("is read with the metadata, and is not metadata", () => {
    const out = [`@tms_id ${id}`, "@tms_meta_ticket 0388", '@tms_meta_house "harkonnen of giedi prime"', ""].join("\n");
    expect(parseSessionOptions(out)).toEqual({
      tmsId: id,
      meta: { ticket: "0388", house: "harkonnen of giedi prime" },
    });
  });

  test("is unquoted as show-options prints it", () => {
    expect(parseOwnIdOption('@tms_meta_ticket 0388\n@tms_id "red rising"\n')).toBe("red rising");
  });

  test("is \"\" when there is no @tms_id line", () => {
    expect(parseOwnIdOption("@tms_meta_ticket 0388\n@tms_idle 1\n")).toBe("");
    expect(parseSessionOptions("@tms_meta_ticket 0388\n")).toEqual({ tmsId: "", meta: { ticket: "0388" } });
    expect(parseOwnIdOption("")).toBe("");
  });
});

/**
 * Calls an export of src/tmux.ts in a child process aimed at `server`: tmux.ts spawns tmux with the
 * environment the process started with, so this process can't point it elsewhere.
 * The arguments travel as JSON, so an array stays an array.
 */
async function call(server: Server, fn: string, ...args: unknown[]): Promise<{ ok: boolean; value: unknown }> {
  const module = resolve(import.meta.dir, "../src/tmux.ts");
  const script = `
    const tmux = await import(${JSON.stringify(module)});
    try {
      const value = await tmux[${JSON.stringify(fn)}](...JSON.parse(process.argv[1]));
      console.log(JSON.stringify({ ok: true, value: value instanceof Map ? [...value] : value ?? null }));
    } catch (error) {
      console.log(JSON.stringify({ ok: false, value: error.message }));
    }`;
  const proc = Bun.spawn(["bun", "-e", script, JSON.stringify(args)], {
    env: {
      ...process.env,
      // Kept away from the developer's state and config, as test/helpers/e2e.ts does for the CLI.
      XDG_STATE_HOME: `${server.dir}/state`,
      XDG_CONFIG_HOME: `${server.dir}/config`,
      TMS_STATE_PATH: undefined,
      TMS_CONFIG_PATH: undefined,
      TMUX: `${server.socket()},0,0`,
      TMUX_PANE: "",
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return JSON.parse(out);
}

describe.skipIf(!hasTmux)("@tms_id on a live server", () => {
  let server: Server;
  const option = (name: string) => server.tmux("show-options", "-v", "-t", `=${name}:`, "@tms_id");

  beforeEach(() => {
    server = startServer("session-id");
    // A session tms did not create, so it has no id.
    server.tmux("new-session", "-d", "-s", "scratch");
  });
  afterEach(() => server.kill());

  test("a session without an id gets one, once", async () => {
    expect(option("scratch")).toBe("");
    const first = await call(server, "ensureTmsId", "scratch");
    const second = await call(server, "ensureTmsId", "scratch");
    expect(first.ok).toBe(true);
    expect(first.value).toMatch(UUID);
    expect(second.value).toBe(first.value);
    expect(option("scratch")).toBe(first.value as string);
  });

  test("callers racing on one session agree on one id", async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => call(server, "ensureTmsId", "scratch")));
    expect(new Set(ids.map((id) => id.value)).size).toBe(1);
    expect(option("scratch")).toBe(ids[0]!.value as string);
  });

  test("ensuring the id of a session that doesn't exist fails", async () => {
    const result = await call(server, "ensureTmsId", "nowhere");
    expect(result.ok).toBe(false);
  });

  test("the id survives a rename", async () => {
    const { value: id } = await call(server, "ensureTmsId", "scratch");
    server.tmux("rename-session", "-t", "=scratch", "impl-quotas");
    const { ok, value } = await call(server, "liveSessionsByTmsId");
    expect(ok).toBe(true);
    const sessions = new Map(value as [string, SessionRow][]);
    expect(sessions.get(id as string)?.name).toBe("impl-quotas");
  });

  test("a session tms creates has an id from the start", async () => {
    const { ok } = await call(server, "create", "impl-quotas", server.dir);
    expect(ok).toBe(true);
    // Read straight from tmux: nothing has asked tms for the id yet.
    expect(option("impl-quotas")).toMatch(UUID);
    expect(option("impl-quotas")).not.toBe(option("scratch"));
  });

  test("only a session's own @tms_id counts, not one it inherits", async () => {
    const elsewhere = "11111111-2222-4333-8444-555555555555";
    // tmux formats show each of these for a session, and the server value even over the session's own.
    server.tmux("set-option", "-s", "@tms_id", elsewhere);
    server.tmux("set-option", "-g", "@tms_id", elsewhere);
    server.tmux("set-option", "-gw", "@tms_id", elsewhere);
    server.tmux("set-option", "-p", "-t", "=scratch:", "@tms_id", elsewhere);
    server.tmux("new-session", "-d", "-s", "impl-quotas");
    const { value: id } = await call(server, "ensureTmsId", "scratch");
    const { ok, value } = await call(server, "liveSessionsByTmsId");
    expect(ok).toBe(true);
    expect((value as [string, SessionRow][]).map(([tmsId, row]) => [tmsId, row.name])).toEqual([[id as string, "scratch"]]);
  });

  test("a session's own id that equals the server-wide value still counts", async () => {
    const { value: id } = await call(server, "ensureTmsId", "scratch");
    server.tmux("set-option", "-g", "@tms_id", id as string);
    const { ok, value } = await call(server, "liveSessionsByTmsId");
    expect(ok).toBe(true);
    expect((value as [string, SessionRow][]).map(([tmsId, row]) => [tmsId, row.name])).toEqual([[id as string, "scratch"]]);
  });

  test("ensuring an id that another session shares fails, naming both, and changes nothing", async () => {
    server.tmux("new-session", "-d", "-s", "scratch-copy");
    server.tmux("new-session", "-d", "-s", "plan-quotas");
    const shared = "11111111-2222-4333-8444-555555555555";
    server.tmux("set-option", "-t", "=scratch:", "@tms_id", shared);
    server.tmux("set-option", "-t", "=scratch-copy:", "@tms_id", shared);
    const { ok, value } = await call(server, "ensureTmsId", "scratch");
    expect(ok).toBe(false);
    expect(value).toContain('"scratch"');
    expect(value).toContain('"scratch-copy"');
    expect(option("scratch")).toBe(shared);
    expect(option("scratch-copy")).toBe(shared);
    // A session outside the clash still gets its id.
    expect((await call(server, "ensureTmsId", "plan-quotas")).ok).toBe(true);
  });

  test("the snapshot carries each session's own id, and assigns none", async () => {
    const own = "11111111-2222-4333-8444-555555555555";
    const global = "66666666-7777-4888-9999-aaaaaaaaaaaa";
    server.tmux("new-session", "-d", "-s", "arrakis");
    server.tmux("new-session", "-d", "-s", "caladan");
    server.tmux("set-option", "-t", "=arrakis:", "@tms_id", own);
    server.tmux("set-option", "-g", "@tms_id", global);
    const { ok, value } = await call(server, "snapshot", []);
    expect(ok).toBe(true);
    const ids = Object.fromEntries((value as { sessions: Session[] }).sessions.map((s) => [s.name, s.tmsId]));
    expect(ids).toEqual({ arrakis: own, caladan: "", scratch: "" });
    expect(option("caladan")).toBe("");
    expect(option("scratch")).toBe("");
  });

  test("when one session can't be read, each is read alone, and the missing one has no id", async () => {
    server.tmux("new-session", "-d", "-s", "arrakis");
    server.tmux("set-option", "-t", "=arrakis:", "@tms_id", "11111111-2222-4333-8444-555555555555");
    server.tmux("set-option", "-t", "=arrakis:", "@tms_meta_ticket", "0388");
    const arrakis = server.tmux("display-message", "-p", "-t", "=arrakis:", "#{session_id}");
    // "$999" is no session, so the chained call fails and each session is read on its own.
    const { value } = await call(server, "sessionOptionsOf", ["$999", arrakis]);
    expect(value).toEqual([
      { meta: {}, tmsId: "" },
      { meta: { ticket: "0388" }, tmsId: "11111111-2222-4333-8444-555555555555" },
    ]);
  });

  test("a shared id is refused, naming both sessions, and neither option is changed", async () => {
    server.tmux("new-session", "-d", "-s", "scratch-copy");
    const shared = "11111111-2222-4333-8444-555555555555";
    server.tmux("set-option", "-t", "=scratch:", "@tms_id", shared);
    server.tmux("set-option", "-t", "=scratch-copy:", "@tms_id", shared);
    const { ok, value } = await call(server, "liveSessionsByTmsId");
    expect(ok).toBe(false);
    expect(value).toContain('"scratch"');
    expect(value).toContain('"scratch-copy"');
    expect(option("scratch")).toBe(shared);
    expect(option("scratch-copy")).toBe(shared);
  });
});
