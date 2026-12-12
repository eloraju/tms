import type { Database } from "bun:sqlite";
import { getConfig } from "../../config";
import { moveContextTo } from "../../context-move";
import { adoptSession, Refused, refuse, releaseSession, usingStore } from "../../context-session";
import { contextTree, historyEntries, parseContextKey, parsePath, parseTitle, renderHistory, renderTree } from "../../contexts";
import type { SessionRow } from "../../session-id";
import * as tmux from "../../tmux";
import { fail, parseArgs, targetSession } from "../shared";

export { Refused, refuse };

export const usage = `  tms context adopt "<path>" [--session <name>]
                              make the session a member of the context at the path: context keys
                              separated by "/", e.g. "Atreides / Arrakis"; missing levels are
                              created, and a session that was a member elsewhere moves (the
                              default is the caller's session)
  tms context clear archived ["<path>"] [--unused-days <n>] [--json]
                              remove the archived context at the path and every context inside
                              it, with their context history; refused while any of them has a member.
                              Without a path, every archived context: those with a member stay.
                              With --unused-days, only contexts with nothing recorded in them for
                              more than n days, and whose inner contexts all go too
  tms context history "<path>" [--json]
                              list the agent sessions that have been part of the context at the
                              path and of the contexts inside it, also once their sessions are gone
  tms context list [--json]   print the contexts as a tree, each by its context key, with its
                              title and its members
  tms context move "<path>" (--under "<path>" | --top) [--replace-archived]
                              put the context, with its members and inner contexts, inside
                              another, or at the top level; missing levels are created. Refused
                              when the destination holds a context with the same context key.
                              With --replace-archived, an archived one is cleared first, with
                              the contexts inside it and their context history
  tms context rename "<path>" "<new context key>" [--replace-archived]
                              give the context at the path another context key; its members, its
                              inner contexts, its title and its context history stay. Refused
                              when a context beside it has that context key. With
                              --replace-archived, an archived context that has it is cleared
                              first, with the contexts inside it and their context history
  tms context release [--session <name>]
                              take the session out of its context, back to no context (the
                              default is the caller's session); one in no context is not an error
  tms context title "<path>" "<text>"
                              set the title of the context at the path; an empty text
                              clears it, and the path must exist`;

/**
 * `tms context <command>`. Returns false for an unknown command, or for a known one given more
 * arguments than it takes. Typed by people and scripts, so an unknown flag counts as an argument.
 */
export async function context(args: string[]): Promise<boolean> {
  // title takes no flags, so it reads its arguments before the shared parsing: a text such as
  // "--json" or "--session=x" is a title like any other.
  if (args[0] === "title") return title(args.slice(1));
  // Only move takes --under and --top, and only move and rename --replace-archived, and each reads
  // its own.
  // No path may start with "--", so to adopt they are refused as paths, and to release and list as
  // extra arguments.
  const { values, flags, positional } = parseArgs(args, ["session"], ["json"], { unknown: "keep" });
  const [command, ...rest] = positional;
  // parseArgs reads an empty value as not given; here that would quietly mean the caller's session.
  if (values.session === undefined && hasEmpty(args, "session")) return false;
  // `--session --json` is a slip, not a session named "--json".
  if (values.session?.startsWith("--")) return false;
  switch (command) {
    case "adopt": {
      if (rest.length !== 1 || flags.json) return false;
      // The path and the session are checked before the store is opened, so a refusal leaves it
      // unchanged. The session may still be given its session id, which is harmless.
      const parsed = parsePath(rest[0]!);
      if ("problem" in parsed) fail(parsed.problem);
      const session = await targetSession(values.session);
      await failing(() => adoptSession(session, parsed.contextKeys, getConfig().config.agent.ignoreWhenPaneRuns));
      return true;
    }
    case "move": {
      // --replace-archived may stand anywhere after "move", and given twice it is still one flag.
      const move = parseArgs(args, ["session", "under"], ["json", "top", "replace-archived"], { unknown: "keep" });
      const [, ...moveRest] = move.positional;
      if (moveRest.length !== 1 || move.values.session !== undefined || move.flags.json) return false;
      // Exactly one destination. An empty --under is not the top level, a second --under does not
      // quietly replace the first, and `--under --json` is a slip, not a context with the context key "--json".
      const { under } = move.values;
      if ((under === undefined) === !move.flags.top) return false;
      if (under === undefined && hasEmpty(args, "under")) return false;
      if (args.filter((arg) => arg === "--under" || arg.startsWith("--under=")).length > 1) return false;
      if (under !== undefined && MOVE_FLAGS.includes(under)) return false;
      // Both paths are checked before the store is opened, so a refusal changes nothing.
      const parsed = parsePath(moveRest[0]!);
      if ("problem" in parsed) fail(parsed.problem);
      let destination: string[] | null = null;
      if (under !== undefined) {
        const parsedUnder = parsePath(under);
        if ("problem" in parsedUnder) fail(parsedUnder.problem);
        destination = parsedUnder.contextKeys;
      }
      const options = { replaceArchived: move.flags["replace-archived"] };
      await failing(() => moveContextTo(parsed.contextKeys, destination, options));
      return true;
    }
    case "clear": {
      // Only clear takes --unused-days, and it reads it itself, as move does --under.
      const clear = parseArgs(args, ["session", "unused-days"], ["json"], { unknown: "keep" });
      const [, ...clearRest] = clear.positional;
      // "archived" comes before the path, so that a context with the context key "archived" is unambiguous.
      if (clearRest.length < 1 || clearRest.length > 2 || clearRest[0] !== "archived") return false;
      if (clear.values.session !== undefined) return false;
      // A whole number of days, given once: an empty, negative or other value is a slip, not 0 days.
      const days = clear.values["unused-days"];
      if (days === undefined && hasEmpty(args, "unused-days")) return false;
      if (args.filter((arg) => arg === "--unused-days" || arg.startsWith("--unused-days=")).length > 1) return false;
      if (days !== undefined && !/^\d+$/.test(days)) return false;
      const unused = days === undefined ? undefined : { days: Number(days), now: Date.now() };
      if (clearRest.length === 1) {
        const { clearArchived } = await import("../../store/contexts");
        // A missing store holds no contexts, and clearing never creates it.
        const { result = [] } = await withStore({ create: false }, (db) => clearArchived(db, unused));
        if (flags.json) console.log(JSON.stringify({ cleared: result }, null, 2));
        else if (result.length > 0) console.log(result.map((contextKeys) => contextKeys.join(" / ")).join("\n"));
        return true;
      }
      // Checked before the store is opened, so a refusal changes nothing.
      const parsed = parsePath(clearRest[1]!);
      if ("problem" in parsed) fail(parsed.problem);
      const { clearContexts } = await import("../../store/contexts");
      // Refused inside withStore, so the ended members it dropped are kept too.
      const { result } = await withStore({ create: false }, (db) => {
        const outcome = clearContexts(db, parsed.contextKeys, unused);
        if ("refused" in outcome) refuse(outcome.message);
        return outcome.cleared;
      });
      // A missing store holds no contexts, and clearing never creates it.
      if (!result) fail(`no context "${parsed.contextKeys.join(" / ")}"`);
      // console.log, for the reason given under list.
      if (flags.json) console.log(JSON.stringify({ cleared: result }, null, 2));
      // By age, a path may clear nothing, which prints nothing.
      else if (result.length > 0) console.log(result.map((contextKeys) => contextKeys.join(" / ")).join("\n"));
      return true;
    }
    case "rename": {
      // rename reads --replace-archived itself, as move does. It may
      // stand anywhere after "rename", and given twice it is still one flag.
      const rename = parseArgs(args, ["session"], ["json", "replace-archived"], { unknown: "keep" });
      const [, ...renameRest] = rename.positional;
      // Any other flag was kept as an argument, so it is one too many.
      if (renameRest.length !== 2 || values.session !== undefined || flags.json) return false;
      // Both are checked before the store is opened, so a refusal changes nothing.
      const parsed = parsePath(renameRest[0]!);
      if ("problem" in parsed) fail(parsed.problem);
      const key = parseContextKey(renameRest[1]!);
      if ("problem" in key) fail(key.problem);
      const options = { replaceArchived: rename.flags["replace-archived"] };
      const { renameContext } = await import("../../store/contexts");
      // Refused inside withStore, so the ended members it dropped are kept too.
      const { result } = await withStore({ create: false }, (db) => {
        const refused = renameContext(db, parsed.contextKeys, key.contextKey, Date.now(), options);
        if (refused) refuse(refused.message);
        return true;
      });
      // A missing store holds no contexts, and renaming never creates it.
      if (!result) fail(`no context "${parsed.contextKeys.join(" / ")}"`);
      return true;
    }
    case "release": {
      if (rest.length > 0 || flags.json) return false;
      const session = await targetSession(values.session);
      await failing(() => releaseSession(session));
      return true;
    }
    case "history": {
      if (rest.length !== 1 || values.session !== undefined) return false;
      const parsed = parsePath(rest[0]!);
      if ("problem" in parsed) fail(parsed.problem);
      const { readContexts } = await import("../../store/contexts");
      const { readHistory } = await import("../../store/history");
      // Listing never creates the store: a missing one holds no contexts.
      const { result } = await withStore({ create: false }, (db) =>
        historyEntries(readContexts(db).contexts, readHistory(db), parsed.contextKeys),
      );
      if (!result) fail(`no context "${parsed.contextKeys.join(" / ")}"`);
      if (flags.json) console.log(JSON.stringify({ entries: result }, null, 2));
      else {
        // console.log, for the reason given under list.
        const text = renderHistory(result, tmux.tildify);
        if (text) console.log(text.slice(0, -1));
      }
      return true;
    }
    case "list": {
      if (rest.length > 0 || values.session !== undefined) return false;
      const { readContexts } = await import("../../store/contexts");
      // Listing never creates the store: a missing one holds no contexts.
      const { result, live } = await withStore({ create: false }, readContexts);
      const tree = contextTree(result?.contexts ?? [], result?.members ?? [], live);
      if (flags.json) console.log(JSON.stringify({ contexts: tree }, null, 2));
      else {
        // console.log writes synchronously: process.stdout.write to a pipe can be cut off by the exit that follows.
        const text = renderTree(tree);
        if (text) console.log(text.slice(0, -1));
      }
      return true;
    }
    default:
      return false;
  }
}

/** `tms context title "<path>" "<text>"`. Every argument is positional. */
async function title(args: string[]): Promise<boolean> {
  if (args.length !== 2) return false;
  // Both are checked before the store is opened, so a refusal changes nothing.
  const parsed = parsePath(args[0]!);
  if ("problem" in parsed) fail(parsed.problem);
  const text = parseTitle(args[1]!);
  if ("problem" in text) fail(text.problem);
  const { setTitle } = await import("../../store/contexts");
  const missing = `no context "${parsed.contextKeys.join(" / ")}"`;
  // Refused inside withStore, so the ended members it dropped are kept too.
  const { result } = await withStore({ create: false }, (db) => {
    if (!setTitle(db, parsed.contextKeys, text.title, Date.now())) refuse(missing);
    return true;
  });
  // A missing store holds no contexts, and setting a title never creates it.
  if (!result) fail(missing);
  return true;
}

/** The flags `tms context move` takes, as typed. None of them is a destination. */
const MOVE_FLAGS = ["--under", "--top", "--replace-archived", "--session", "--json"];

/** Whether `--<name>` was given with an empty value, which parseArgs reads as not given. */
const hasEmpty = (args: readonly string[], name: string) =>
  args.some((arg, i) => arg === `--${name}=` || (arg === `--${name}` && !args[i + 1]));

/**
 * The one way a context command reaches the store: `usingStore`, with a refusal turned into the
 * command's end. A `use` that calls `refuse` leaves the store as it was, and tms exits 1 with
 * the message.
 */
export function withStore<T>(
  options: { create: boolean },
  use: (db: Database) => T,
): Promise<{ result: T | undefined; live: Map<string, SessionRow> }> {
  return failing(() => usingStore(options, use));
}

/** Runs what a command does. A `Refused` ends tms with its message; every other error propagates. */
async function failing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Refused) fail(error.message);
    throw error;
  }
}
