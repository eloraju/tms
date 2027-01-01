#!/usr/bin/env bun
// Session registry: an address book of the Claude sessions working on one
// chapter (or one arc or saga, for an inquisitor). It says who to
// message, never whether they are busy.
//
// Files live in the git directory shared by all worktrees, so every
// worktree sees the same registry and nothing can be committed:
//   <git common dir>/claude-swarm/<scope>/<role>-<issue>.json
//
// Usage:
//   registry.ts register --scope chapter-123 --role impl --issue 131 \
//                        --session-id <id> --name <claude session name> \
//                        [--worktree <path>]
//   registry.ts end      --scope chapter-123 --role impl --issue 131
//   registry.ts peer     --scope chapter-123 --role impl [--issue 131]
//   registry.ts list     --scope chapter-123 [--all]
//   registry.ts clear    --scope chapter-123
//
// peer without --issue answers with the one entry of the role in the scope
// that is not ended. It refuses when there is none, and when there are
// several it lists each one's issue and name and asks for --issue.
//
// register records the folder the session works in: the caller's own, or
// the one given with --worktree when it registers another session.
//
// CLAUDE_SWARM_DIR overrides the registry location (used by tests).

import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

type Entry = {
  role: string;
  issue: number;
  scope: string;
  name: string;
  sessionId: string;
  worktree: string;
  startedAt: string;
  endedAt: string | null;
};

function fail(message: string): never {
  console.error(`registry: ${message}`);
  process.exit(1);
}

function parseFlags(args: string[]): Record<string, string | true> {
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) fail(`unexpected argument "${arg}"`);
    const next = args[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[arg.slice(2)] = true;
    } else {
      flags[arg.slice(2)] = next;
      i++;
    }
  }
  return flags;
}

function need(flags: Record<string, string | true>, key: string): string {
  const value = flags[key];
  if (typeof value !== "string" || value === "") fail(`--${key} is required`);
  return value;
}

async function rootDir(): Promise<string> {
  if (process.env.CLAUDE_SWARM_DIR) return process.env.CLAUDE_SWARM_DIR;
  const out = await Bun.$`git rev-parse --path-format=absolute --git-common-dir`
    .quiet()
    .nothrow();
  if (out.exitCode !== 0) fail("not inside a git repository");
  return join(out.stdout.toString().trim(), "claude-swarm");
}

function checkScope(scope: string): string {
  if (!/^(saga|arc|chapter)-\d+$/.test(scope)) {
    fail(`--scope must look like chapter-123, arc-45 or saga-10, got "${scope}"`);
  }
  return scope;
}

async function readEntries(dir: string): Promise<Entry[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const entries: Entry[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    try {
      entries.push((await Bun.file(join(dir, name)).json()) as Entry);
    } catch {
      console.error(`registry: skipping unreadable entry ${name}`);
    }
  }
  return entries;
}

const [command, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);
if (!command) fail("a command is required: register, end, peer, list, clear");

const scope = checkScope(need(flags, "scope"));
const dir = join(await rootDir(), scope);

function needRole(): string {
  const role = need(flags, "role");
  if (!/^[a-z]+(-[a-z]+)*$/.test(role)) {
    fail(`--role must be lowercase words joined by "-", got "${role}"`);
  }
  return role;
}

function entryPath(): string {
  const role = needRole();
  const issue = need(flags, "issue");
  if (!/^\d+$/.test(issue)) fail(`--issue must be a number, got "${issue}"`);
  return join(dir, `${role}-${issue}.json`);
}

switch (command) {
  case "register": {
    const path = entryPath();
    const worktree =
      flags.worktree === undefined ? process.cwd() : resolve(need(flags, "worktree"));
    const entry: Entry = {
      role: need(flags, "role"),
      issue: Number(need(flags, "issue")),
      scope,
      name: need(flags, "name"),
      sessionId: need(flags, "session-id"),
      worktree,
      startedAt: new Date().toISOString(),
      endedAt: null,
    };
    await mkdir(dir, { recursive: true });
    await Bun.write(path, JSON.stringify(entry, null, 2) + "\n");
    console.log(JSON.stringify(entry, null, 2));
    break;
  }
  case "end": {
    const path = entryPath();
    const file = Bun.file(path);
    if (!(await file.exists())) fail(`no entry at ${path}`);
    const entry = (await file.json()) as Entry;
    entry.endedAt = new Date().toISOString();
    await Bun.write(path, JSON.stringify(entry, null, 2) + "\n");
    console.log(JSON.stringify(entry, null, 2));
    break;
  }
  case "peer": {
    if (flags.issue !== undefined) {
      const file = Bun.file(entryPath());
      if (!(await file.exists())) fail("no such session is registered");
      console.log(JSON.stringify(await file.json(), null, 2));
      break;
    }
    const role = needRole();
    const live = (await readEntries(dir)).filter(
      (e) => e.role === role && e.endedAt === null,
    );
    if (live.length === 0) fail("no such session is registered");
    if (live.length > 1) {
      const lines = live.map((e) => `  #${e.issue} ${e.name}`).join("\n");
      fail(
        `${live.length} ${role} sessions are registered in ${scope}; give --issue for one of them:\n${lines}`,
      );
    }
    console.log(JSON.stringify(live[0], null, 2));
    break;
  }
  case "list": {
    const entries = await readEntries(dir);
    const shown = flags.all ? entries : entries.filter((e) => e.endedAt === null);
    console.log(JSON.stringify(shown, null, 2));
    break;
  }
  case "clear": {
    await rm(dir, { recursive: true, force: true });
    console.log(`cleared ${scope}`);
    break;
  }
  default:
    fail(`unknown command "${command}"`);
}
