import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = join(import.meta.dir, "registry.ts");
const scope = "chapter-7";
const who = ["--scope", scope, "--role", "impl", "--issue", "12"];
const session = ["--session-id", "abc-123", "--name", "impl-12-spice-harvest"];

// `swarm` holds the registry; `cwd` is the folder the command runs in. Both
// are temporary, so no run reaches the registry of a real checkout.
let swarm: string;
let cwd: string;

beforeEach(async () => {
  swarm = await realpath(await mkdtemp(join(tmpdir(), "registry-swarm-")));
  cwd = await realpath(await mkdtemp(join(tmpdir(), "registry-cwd-")));
});

afterEach(async () => {
  await rm(swarm, { recursive: true, force: true });
  await rm(cwd, { recursive: true, force: true });
});

async function registry(...args: string[]) {
  const proc = Bun.spawn(["bun", script, ...args], {
    cwd,
    env: { ...process.env, CLAUDE_SWARM_DIR: swarm },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

async function entryFiles(): Promise<string[]> {
  try {
    return await readdir(join(swarm, scope));
  } catch {
    return [];
  }
}

describe("register --worktree", () => {
  test("an entry records the folder it is given", async () => {
    const given = join(tmpdir(), "arrakis", "sietch-tabr");
    const out = await registry("register", ...who, ...session, "--worktree", given);
    expect(out.exitCode).toBe(0);

    const entry = JSON.parse(out.stdout);
    expect(entry.worktree).toBe(given);
    expect(entry).toMatchObject({
      role: "impl",
      issue: 12,
      scope,
      name: "impl-12-spice-harvest",
      sessionId: "abc-123",
      endedAt: null,
    });

    const peer = await registry("peer", ...who);
    expect(peer.exitCode).toBe(0);
    expect(JSON.parse(peer.stdout)).toEqual(entry);

    const list = await registry("list", "--scope", scope);
    expect(list.exitCode).toBe(0);
    expect(JSON.parse(list.stdout)).toEqual([entry]);
  });

  test("a relative path is made absolute from the folder the command ran in", async () => {
    const out = await registry("register", ...who, ...session, "--worktree", "../caladan/./keep");
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout).worktree).toBe(resolve(cwd, "..", "caladan", "keep"));
  });

  test("without the flag the entry records the folder the command ran in", async () => {
    const out = await registry("register", ...who, ...session);
    expect(out.exitCode).toBe(0);
    const entry = JSON.parse(out.stdout);
    expect(entry.worktree).toBe(cwd);

    const peer = await registry("peer", ...who);
    expect(JSON.parse(peer.stdout)).toEqual(entry);
  });

  test("the flag with no path fails naming the flag and writes no entry", async () => {
    for (const args of [
      [...who, ...session, "--worktree"],
      [...who, "--worktree", ...session],
      [...who, ...session, "--worktree", ""],
    ]) {
      const out = await registry("register", ...args);
      expect(out.exitCode).toBe(1);
      expect(out.stderr).toContain("registry: --worktree is required");
      expect(out.stdout).toBe("");
      expect(await entryFiles()).toEqual([]);
    }
  });
});

describe("peer without --issue", () => {
  async function register(scopeName: string, role: string, issue: string, name: string) {
    const out = await registry(
      "register",
      "--scope",
      scopeName,
      "--role",
      role,
      "--issue",
      issue,
      "--session-id",
      `id-${role}-${issue}`,
      "--name",
      name,
    );
    expect(out.exitCode).toBe(0);
    return JSON.parse(out.stdout);
  }

  test("one entry of the role not ended answers, and an ended one is passed over", async () => {
    await register(scope, "legate", "21", "legate-21-house-atreides");
    const endOut = await registry("end", "--scope", scope, "--role", "legate", "--issue", "21");
    expect(endOut.exitCode).toBe(0);
    const live = await register(scope, "legate", "30", "legate-30-house-harkonnen");

    const out = await registry("peer", "--scope", scope, "--role", "legate");
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual(live);
  });

  test("no entry of the role is refused as before", async () => {
    await register(scope, "impl", "12", "impl-12-spice-harvest");

    const out = await registry("peer", "--scope", scope, "--role", "legate");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain("no such session is registered");
    expect(out.stdout).toBe("");
  });

  test("an empty scope is refused as before", async () => {
    const out = await registry("peer", "--scope", scope, "--role", "legate");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain("no such session is registered");
  });

  test("only ended entries of the role are refused as before", async () => {
    await register(scope, "legate", "21", "legate-21-house-atreides");
    await registry("end", "--scope", scope, "--role", "legate", "--issue", "21");

    const out = await registry("peer", "--scope", scope, "--role", "legate");
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain("no such session is registered");
    expect(out.stdout).toBe("");
  });

  test("several entries of the role are refused, naming each, and --issue is asked for", async () => {
    await register(scope, "impl", "12", "impl-12-spice-harvest");
    await register(scope, "impl", "13", "impl-13-stillsuit-seals");

    const out = await registry("peer", "--scope", scope, "--role", "impl");
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain("#12");
    expect(out.stderr).toContain("impl-12-spice-harvest");
    expect(out.stderr).toContain("#13");
    expect(out.stderr).toContain("impl-13-stillsuit-seals");
    expect(out.stderr).toContain("--issue");
  });

  test("with --issue the one entry is answered even when the role has several", async () => {
    await register(scope, "impl", "12", "impl-12-spice-harvest");
    const second = await register(scope, "impl", "13", "impl-13-stillsuit-seals");

    const out = await registry("peer", "--scope", scope, "--role", "impl", "--issue", "13");
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual(second);
  });

  test("a role that is not lowercase words joined by - is refused", async () => {
    await register(scope, "legate", "21", "legate-21-house-atreides");
    for (const role of ["Legate", "chapter_master", "-master", "chapter-", "chapter--master"]) {
      const out = await registry("peer", "--scope", scope, "--role", role);
      expect(out.exitCode).toBe(1);
      expect(out.stderr).toContain(`--role must be lowercase words joined by "-", got "${role}"`);
      expect(out.stdout).toBe("");
    }
  });
});

describe("a role of several words", () => {
  const master = ["--scope", scope, "--role", "chapter-master"];

  test("is registered, looked up with and without --issue, and ended", async () => {
    const reg = await registry(
      "register",
      ...master,
      ...["--issue", "7", "--session-id", "id-master-7", "--name", "chapter-master-7-spice-harvest"],
    );
    expect(reg.stderr).toBe("");
    expect(reg.exitCode).toBe(0);
    const entry = JSON.parse(reg.stdout);
    expect(entry).toMatchObject({ role: "chapter-master", issue: 7, scope, endedAt: null });
    expect(await entryFiles()).toEqual(["chapter-master-7.json"]);

    for (const args of [master, [...master, "--issue", "7"]]) {
      const peer = await registry("peer", ...args);
      expect(peer.exitCode).toBe(0);
      expect(JSON.parse(peer.stdout)).toEqual(entry);
    }

    const end = await registry("end", ...master, "--issue", "7");
    expect(end.exitCode).toBe(0);
    const ended = JSON.parse(end.stdout);
    expect(ended).toEqual({ ...entry, endedAt: expect.any(String) });

    const all = await registry("list", "--scope", scope, "--all");
    expect(JSON.parse(all.stdout)).toEqual([ended]);
    expect((await registry("peer", ...master)).exitCode).toBe(1);
  });
});

// Chapter scenario "A peer lookup without an issue answers": the arguments
// are the ones the skills print for the legate, written here and not read
// from a skill file.
describe("chapter: a peer lookup without an issue answers", () => {
  test("a live legate in the arc's scope is found with the scope and the role alone", async () => {
    const reg = await registry(
      "register",
      ...["--scope", "arc-170", "--role", "legate", "--issue", "170"],
      ...["--session-id", "id-legate-170", "--name", "legate-170-sun-eater"],
    );
    expect(reg.exitCode).toBe(0);
    const legate = JSON.parse(reg.stdout);

    const out = await registry("peer", "--scope", "arc-170", "--role", "legate");
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual(legate);
    expect(out.stderr).not.toContain("--issue");
    expect(out.stderr).not.toContain("issue");
  });
});
