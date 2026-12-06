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
