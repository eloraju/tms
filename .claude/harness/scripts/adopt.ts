#!/usr/bin/env bun
// Adopt the calling session into the context of the issue it works on:
// `<repository> / #<arc> / #<chapter>`. A saga and a scene are not levels,
// so a scene's session sits at its chapter and a saga's at the repository.
//
// Usage:
//   adopt.ts <issue>
//   adopt.ts title <issue> "<text>"
//
// After a successful adopt it prints one entry for each level of the path that
// is an issue and has no title, for the calling agent session to word one
// with `title`; with every level titled it prints nothing. `title` sets the
// title of an arc's or a chapter's level, and keeps one that is there.
//
// Otherwise it is silent and exits 0 whatever happens: outside tmux, without a
// tms on PATH, with a tms that cannot adopt, or when gh fails. A stage skill
// runs it at its start and must carry on either way. The one exception is a
// title that is empty or too long: `title` refuses it on stderr and
// exits 1, so that the session shortens it and tries again.
//
// The path is built by a pure function, and `run` takes its gh runner, its
// tms runner and its environment, so the tests need neither.

import { chainOf, kind, type Gh, type Issue } from "./chain.ts";

/** Runs tms with these arguments. */
export type Tms = (
  args: string[],
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** The kinds of issue that are levels of the path, top down. */
const LEVELS = ["arc", "chapter"];

/** The longest title, in characters, that still fits the picker when nested deep. */
export const TITLE_LIMIT = 30;

/** How the agent session runs `title`; the entries end with it. */
const TITLE = "bun .claude/harness/scripts/adopt.ts title";

/** A context as `tms context list --json` gives it. */
interface Context {
  contextKey: string;
  title: string | null;
  contexts: Context[];
}

/**
 * The context path for a chain, top down: the repository's short name, then
 * `#<number>` for each arc and chapter in it. The context keys are issue numbers
 * and not issue titles, because a context is found by its exact context key and
 * a retitled issue would open a second one.
 */
export function pathOf(repository: string, chain: readonly Issue[]): string {
  return levelsOf(repository, chain).names.join(" / ");
}

/** The issues that are levels of the chain, top down, and the context path they give. */
function levelsOf(repository: string, chain: readonly Issue[]): { issues: Issue[]; names: string[] } {
  const issues = chain.filter((issue) => LEVELS.includes(kind(issue)));
  return { issues, names: [repository, ...issues.map((issue) => `#${issue.number}`)] };
}

/** The repository's short name and the chain of `issue`, or null when gh cannot give them. */
async function chainWithRepository(gh: Gh, issue: number): Promise<{ repository: string; chain: Issue[] } | null> {
  const repo = await gh(["repo", "view", "--json", "name"]);
  if (repo.exitCode !== 0) return null;
  const repository = (JSON.parse(repo.stdout) as { name: string }).name;
  if (!repository) return null;
  return { repository, chain: await chainOf(gh, issue) };
}

/** The top-level contexts tms lists, or null when it cannot list them. */
async function listContexts(tms: Tms): Promise<Context[] | null> {
  const listed = await tms(["context", "list", "--json"]);
  if (listed.exitCode !== 0) return null;
  const contexts = (JSON.parse(listed.stdout) as { contexts?: unknown }).contexts;
  return Array.isArray(contexts) ? (contexts as Context[]) : null;
}

/**
 * Each context along `contextKeys`, top down, with the contexts beside it (same parent, itself left
 * out), or null when one of them is not there. A tms from before the list had `contextKey` has no
 * context to find, so with it this is null.
 */
function walk(top: Context[], contextKeys: readonly string[]): { node: Context; beside: Context[] }[] | null {
  const found: { node: Context; beside: Context[] }[] = [];
  let level = top;
  for (const contextKey of contextKeys) {
    const node = level.find((context) => context.contextKey === contextKey);
    if (!node) return null;
    found.push({ node, beside: level.filter((context) => context !== node) });
    level = node.contexts ?? [];
  }
  return found;
}

/** The entries for the levels with no title, each ending with the command to run. */
function renderEntries(entries: { issue: Issue; beside: Context[] }[]): string {
  const lines = [`Give each heading below a title of at most ${TITLE_LIMIT} characters, in the style of the titles beside it.`];
  for (const { issue, beside } of entries) {
    lines.push("", `#${issue.number} ${issue.title}`);
    lines.push(beside.length === 0 ? "  beside it: nothing" : "  beside it:");
    for (const context of beside) lines.push(`    ${context.contextKey} — ${context.title ?? "(none)"}`);
    lines.push(`  run: ${TITLE} ${issue.number} "<text>"`);
  }
  return lines.join("\n");
}

const ISSUE_NUMBER = /^[1-9]\d*$/;

/**
 * Adopts the caller's session into the context of the issue in `args`, and prints the levels left
 * with no title; or, with `title`, sets one level's title. `tms` is null when no tms is on
 * PATH. Never throws. Resolves to the exit code: 1 only for a refused title.
 */
export async function run(
  gh: Gh,
  tms: Tms | null,
  env: Record<string, string | undefined>,
  args: string[],
): Promise<number> {
  if (args[0] === "title") return title(gh, tms, env, args.slice(1));
  await adopt(gh, tms, env, args);
  return 0;
}

async function adopt(gh: Gh, tms: Tms | null, env: Record<string, string | undefined>, args: string[]): Promise<void> {
  // Checked before any call to gh: outside tmux or without tms there is nothing to do. Without
  // a pane, tms would fall back to whichever session tmux calls current, which may not be ours.
  if (!env.TMUX || !env.TMUX_PANE || !tms) return;
  if (!ISSUE_NUMBER.test(args[0] ?? "")) return;
  try {
    const found = await chainWithRepository(gh, Number(args[0]));
    if (!found) return;
    const { issues, names } = levelsOf(found.repository, found.chain);
    // A saga is no level, so its session sits at the repository. Any other issue with no arc
    // or chapter in its chain, such as an ADR, has no context to go to.
    if (issues.length === 0 && kind(found.chain.at(-1)!) !== "saga") return;
    // No --session: the caller's own session is adopted. A tms that cannot adopt is passed over.
    const adopted = await tms(["context", "adopt", names.join(" / ")]);
    // A saga's session sits at the repository, which is no issue and so gets no title.
    if (adopted.exitCode !== 0 || issues.length === 0) return;
    const top = await listContexts(tms);
    const along = top && walk(top, names);
    if (!along) return;
    // The repository level is not an issue, so it never gets an entry.
    const entries = issues
      .map((issue, i) => ({ issue, ...along[i + 1]! }))
      // null, not merely missing: an entry is printed only where the list says there is no title.
      .filter(({ node }) => node.title === null)
      .map(({ issue, beside }) => ({ issue, beside }));
    if (entries.length > 0) console.log(renderEntries(entries));
  } catch {
    // Whatever went wrong, the skill carries on and nothing is said.
  }
}

async function title(gh: Gh, tms: Tms | null, env: Record<string, string | undefined>, args: string[]): Promise<number> {
  // The words after the issue are the text, so an unquoted text is still the whole text.
  const text = args.slice(1).join(" ").trim();
  const length = [...text].length;
  if (length === 0 || length > TITLE_LIMIT) {
    console.error(`adopt.ts title: a title is 1 to ${TITLE_LIMIT} characters; this one is ${length}.`);
    return 1;
  }
  if (!env.TMUX || !env.TMUX_PANE || !tms) return 0;
  if (!ISSUE_NUMBER.test(args[0] ?? "")) return 0;
  try {
    const found = await chainWithRepository(gh, Number(args[0]));
    if (!found) return 0;
    // Only an arc or a chapter is a level of its own.
    if (!LEVELS.includes(kind(found.chain.at(-1)!))) return 0;
    const { names } = levelsOf(found.repository, found.chain);
    const top = await listContexts(tms);
    const along = top && walk(top, names);
    if (!along) return 0;
    const { node } = along.at(-1)!;
    // The first session to arrive names a heading.
    if (node.title) {
      console.log(`#${args[0]} keeps its title: ${node.title}`);
      return 0;
    }
    await tms(["context", "title", names.join(" / "), text]);
  } catch {
    // Silent, as for adopt.
  }
  return 0;
}

/** Each call may take this long before it is killed, so a stalled gh or tmux never holds up a skill. */
const DEADLINE_MS = 10_000;

const quiet = async (command: string[], env: Record<string, string | undefined>) => {
  const proc = Bun.spawn(command, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: DEADLINE_MS });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};

if (import.meta.main) {
  const env = process.env;
  try {
    const gh: Gh = (args) => quiet(["gh", ...args], env);
    const found = Bun.which("tms", { PATH: env.PATH ?? "" });
    const tms: Tms | null = found ? (args) => quiet([found, ...args], env) : null;
    process.exitCode = await run(gh, tms, env, process.argv.slice(2));
  } catch {
    // Silent, as above.
  }
  process.exit(process.exitCode ?? 0);
}
