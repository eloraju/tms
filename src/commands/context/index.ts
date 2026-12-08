import { existsSync } from "node:fs";
import type { Database } from "bun:sqlite";
import { getConfig } from "../../config";
import { contextTree, historyEntries, parsePath, parseTitle, renderHistory, renderTree } from "../../contexts";
import type { SessionRow } from "../../session-id";
import * as tmux from "../../tmux";
import { fail, parseArgs, targetSession } from "../shared";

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
  tms context move "<path>" (--under "<path>" | --top)
                              put the context, with its members and inner contexts, inside
                              another, or at the top level; missing levels are created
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
  // Only move takes --under and --top, and it reads them itself. No path may start with "--", so
  // to adopt they are refused as paths, and to release and list as extra arguments.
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
      const tmsId = await tmux.ensureTmsId(session.name);
      // Read before the store is opened: the agent sessions running in it now are recorded too.
      const running = (await tmux.runningAgentSessionsIn(session.id, getConfig().config.agent.ignoreWhenPaneRuns)).map(
        (agent) => ({ ...agent, sessionName: session.name }),
      );
      const { adopt } = await import("../../store/contexts");
      await withStore({ create: true }, (db) => adopt(db, tmsId, parsed.contextKeys, Date.now(), running));
      return true;
    }
    case "move": {
      const move = parseArgs(args, ["session", "under"], ["json", "top"], { unknown: "keep" });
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
      const { moveContext } = await import("../../store/contexts");
      // Refused inside withStore, so the ended members it dropped are kept too.
      const { result } = await withStore({ create: false }, (db) => {
        const refused = moveContext(db, parsed.contextKeys, destination, Date.now());
        if (refused) refuse(refused.message);
        return true;
      });
      // A missing store holds no contexts, and moving never creates it.
      if (!result) fail(`no context "${parsed.contextKeys.join(" / ")}"`);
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
    case "release": {
      if (rest.length > 0 || flags.json) return false;
      const session = await targetSession(values.session);
      // A session with no id was never adopted, so it is in no context, and it is not given an id.
      const tmsId = await tmux.tmsIdOf(session);
      if (tmsId === null) fail(`no session "${session.name}"`);
      if (!tmsId) return true;
      const { release } = await import("../../store/contexts");
      // A missing store holds no members, so releasing never creates it.
      await withStore({ create: false }, (db) => release(db, tmsId, Date.now()));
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

/** A command refused after the store was opened. Thrown inside `withStore`, so nothing is saved. */
export class Refused extends Error {}

/** Refuses the command from inside `withStore`: the store is left as it was, and tms exits 1 with `message`. */
export function refuse(message: string): never {
  throw new Refused(message);
}

/** The flags `tms context move` takes, as typed. None of them is a destination. */
const MOVE_FLAGS = ["--under", "--top", "--session", "--json"];

/** Whether `--<name>` was given with an empty value, which parseArgs reads as not given. */
const hasEmpty = (args: readonly string[], name: string) =>
  args.some((arg, i) => arg === `--${name}=` || (arg === `--${name}` && !args[i + 1]));

/**
 * The one way a context command reaches the store. It reads the live sessions first, and stops the
 * command on a session id two sessions share, before the store is changed. Then it forgets the
 * memberships of sessions that have ended, and runs `use`. Without `create`, a missing store is
 * left missing and `use` does not run.
 *
 * When a membership has ended, the drop and `use` run in one transaction, and a `use` that throws,
 * or calls `refuse`, leaves the store as it was. When none has ended, `use` runs on its own, so a
 * command that only reads takes no write lock, and works on a store it can only read.
 */
export async function withStore<T>(
  { create }: { create: boolean },
  use: (db: Database) => T,
): Promise<{ result: T | undefined; live: Map<string, SessionRow> }> {
  // Taken before the read: an adoption stamped at or after it may be for an id the read missed.
  const seenAt = Date.now();
  const live = await liveSessions().catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error)),
  );
  // Loaded here, so commands outside this group never load bun:sqlite.
  const { openStore, storePath } = await import("../../store");
  if (!create && !existsSync(storePath())) return { result: undefined, live: live.sessions };
  const { dropEndedMembers, endedMembers } = await import("../../store/contexts");
  const db = openStore();
  try {
    // With the live sessions unknown, nothing says which have ended, so no membership is dropped.
    const ended = live.known && endedMembers(db, live.sessions.keys(), seenAt) > 0;
    const result = ended
      ? db.transaction(() => {
          dropEndedMembers(db, live.sessions.keys(), seenAt);
          return use(db);
        }).immediate()
      : use(db);
    return { result, live: live.sessions };
  } catch (error) {
    if (error instanceof Refused) fail(error.message);
    throw error;
  } finally {
    db.close();
  }
}

/**
 * The live sessions by session id. With no tmux server, there are none. That says every session
 * has ended only when `$TMUX` names the server, that is, when tms runs inside tmux: outside it, tms
 * asks the default socket, and the sessions may be on another one. No tmux on the PATH says nothing
 * either. In both of those cases `known` is false. Any other failure, such as a socket tms may not
 * open, is an error: it must not read as "every session ended".
 */
async function liveSessions(): Promise<{ sessions: Map<string, SessionRow>; known: boolean }> {
  try {
    return { sessions: await tmux.liveSessionsByTmsId(), known: true };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (/no server running|error connecting to .*\((No such file or directory|Connection refused)\)/.test(error.message)) {
      return { sessions: new Map(), known: Boolean(process.env.TMUX) };
    }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { sessions: new Map(), known: false };
    throw error;
  }
}
