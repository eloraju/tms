#!/usr/bin/env bun
// Start a registered session: choose a new id and a name, write the
// registry entry, and start `claude` with the skill in a tmux session of
// that name, with the caller's settings passed on.
//
// Usage:
//   start.ts <skill> <issue> --model <name> [--name <name>] [--cwd <folder>]
//            [--env NAME]...
//
//   <skill>     impl, strategos, chapter-master or retro; the role follows from it.
//   <issue>     the scene for impl, the chapter for the others. The scope is
//               chapter-<issue>, or for impl the scene's parent chapter.
//   --model     the model the session starts on; required.
//   --name      the session's name; by default <role>-<issue>-<words>, the
//               first words of the issue's title.
//   --cwd       the folder the session works in; by default the caller's.
//   --env NAME  pass the caller's NAME on to the session. CLAUDE_CONFIG_DIR
//               is passed on whenever it is set. No value is ever printed.
//
// Prints the registry entry. Every refusal comes before anything is written
// or started. If tmux then fails to start the session, the entry stays
// written and the error says so. The process runners are injected, so the
// tests pass fakes.

import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Gh, Ran } from "../../skills/tms-harness/shared.ts";

export type { Gh, Ran };

/** Runs one program with these arguments; never throws. */
export type Run = (args: string[]) => Promise<Ran>;

export type Runners = { gh: Gh; tmux: Run; registry: Run };

/** Where the caller is: its folder and its environment. */
export type Place = { cwd: string; env: Record<string, string | undefined> };

/** Where the main part writes: one call per line, as console.log does. */
export type Output = { out: (line: string) => void; err: (line: string) => void };

/** The skills a session is started with, and the role each one's session has. */
export const ROLES: Record<string, string> = {
  impl: "impl",
  strategos: "strategos",
  "chapter-master": "chapter-master",
  retro: "retro",
};

const USAGE =
  "usage: start.ts <skill> <issue> --model <name> [--name <name>] [--cwd <folder>] [--env NAME]...";

/** Passed on whenever the caller has it set. */
const ALWAYS_PASSED = ["CLAUDE_CONFIG_DIR"];

/** How many words of the title the default name takes. */
const NAME_WORDS = 3;

type Options = {
  skill: string;
  issue: number;
  model: string;
  name?: string;
  cwd?: string;
  env: string[];
};

function parse(args: string[]): Options {
  const positional: string[] = [];
  const valued: Record<string, string> = {};
  const env: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (!["model", "name", "cwd", "env"].includes(key)) throw new Error(`unknown option ${arg}\n${USAGE}`);
    const value = args[++i];
    if (value === undefined || value.startsWith("--") || value === "") {
      throw new Error(`${arg} needs a value\n${USAGE}`);
    }
    if (key === "env") env.push(value);
    else valued[key] = value;
  }
  const [skill, issue, ...extra] = positional;
  if (!skill || !issue || extra.length > 0) throw new Error(USAGE);
  if (!(skill in ROLES)) {
    throw new Error(`unknown skill "${skill}"; known: ${Object.keys(ROLES).join(", ")}`);
  }
  if (!/^\d+$/.test(issue)) throw new Error(`"${issue}" is not an issue number`);
  if (!valued.model) throw new Error(`--model is required: name the model the session starts on\n${USAGE}`);
  if (!/^[A-Za-z0-9._\[\]-]+$/.test(valued.model)) throw new Error(`--model "${valued.model}" is not a model name`);
  if (valued.name !== undefined && !/^[A-Za-z0-9_-]+$/.test(valued.name)) {
    throw new Error(`--name may hold only letters, digits, "-" and "_", got "${valued.name}"`);
  }
  for (const name of env) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`--env takes a variable's name, got "${name}"`);
  }
  return { skill, issue: Number(issue), model: valued.model, name: valued.name, cwd: valued.cwd, env };
}

/** `<role>-<issue>-<words>`: the first words of the title, lowercased, letters and digits only. */
export function defaultName(role: string, issue: number, title: string): string {
  const words = title
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9]/g, ""))
    .filter((word) => word !== "")
    .slice(0, NAME_WORDS);
  return [role, String(issue), ...words].join("-");
}

/** A word for a shell's command line, in single quotes. */
function quote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

type IssueRead = { title: string; labels: { name: string }[]; parent: { number: number } | null };

async function readIssue(gh: Gh, issue: number): Promise<IssueRead> {
  const out = await gh(["issue", "view", String(issue), "--json", "title,labels,parent"]);
  if (out.exitCode !== 0) throw new Error(`cannot read #${issue}: ${out.stderr.trim()}`);
  return JSON.parse(out.stdout);
}

async function run(runners: Runners, args: string[], place: Place, print: (line: string) => void): Promise<void> {
  const options = parse(args);
  const role = ROLES[options.skill]!;

  const passed = [...ALWAYS_PASSED.filter((name) => place.env[name] !== undefined), ...options.env];
  for (const name of options.env) {
    if (place.env[name] === undefined) throw new Error(`--env ${name}: ${name} is not set`);
  }

  const cwd = resolve(place.cwd, options.cwd ?? ".");
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${cwd} is not a folder`);

  const issue = await readIssue(runners.gh, options.issue);
  const kind = role === "impl" ? "scene" : "chapter";
  if (!issue.labels.some((label) => label.name === kind)) {
    throw new Error(`#${options.issue} is not a ${kind}; ${options.skill} takes a ${kind}`);
  }
  let chapter = options.issue;
  if (role === "impl") {
    if (!issue.parent) throw new Error(`scene #${options.issue} has no parent chapter`);
    chapter = issue.parent.number;
  }

  const name = options.name ?? defaultName(role, options.issue, issue.title);

  const existing = await runners.tmux(["has-session", "-t", `=${name}`]);
  if (existing.exitCode === 0) throw new Error(`a tmux session named ${name} already exists`);

  const id = crypto.randomUUID();
  const registered = await runners.registry([
    "register",
    "--scope", `chapter-${chapter}`,
    "--role", role,
    "--issue", String(options.issue),
    "--session-id", id,
    "--name", name,
    "--worktree", cwd,
  ]);
  if (registered.exitCode !== 0) throw new Error(`registry: ${registered.stderr.trim()}`);

  const claude = [
    "claude",
    "--permission-mode", "auto",
    "--model", quote(options.model),
    "--name", quote(name),
    "--session-id", quote(id),
    quote(`/${options.skill} ${options.issue}`),
  ].join(" ");
  const started = await runners.tmux([
    "new-session", "-d",
    "-s", name,
    "-c", cwd,
    ...[...new Set(passed)].flatMap((variable) => ["-e", `${variable}=${place.env[variable]}`]),
    claude,
  ]);
  if (started.exitCode !== 0) {
    throw new Error(`the entry for ${name} is written, but tmux did not start it: ${started.stderr.trim()}`);
  }

  print(registered.stdout.trimEnd());
}

/** The script's main part: starts the session `args` asks for and returns the exit code. */
export async function main(
  runners: Runners,
  args: string[],
  output: Output,
  place: Place = { cwd: process.cwd(), env: process.env },
): Promise<number> {
  try {
    await run(runners, args, place, output.out);
    return 0;
  } catch (error) {
    output.err(`start: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function runner(program: string[]): Run {
  return async (args) => {
    const out = await Bun.$`${program} ${args}`.quiet().nothrow();
    return { exitCode: out.exitCode, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
  };
}

if (import.meta.main) {
  process.exit(
    await main(
      {
        gh: runner(["gh"]),
        tmux: runner(["tmux"]),
        registry: runner([process.execPath, join(import.meta.dir, "registry.ts")]),
      },
      process.argv.slice(2),
      { out: (line) => console.log(line), err: (line) => console.error(line) },
    ),
  );
}
