import type { Database } from "bun:sqlite";
import { getConfig } from "../../config";
import { contextTree, historyEntries, parseContextKey, parsePath, parseTitle, renderHistory, renderTree } from "../../contexts";
import { adoptSession, moveContextTo, Refused, refuse, releaseSession, renameContextKey, retitleContext, usingStore } from "../../domain/context-ops";
import type { SessionRow } from "../../session-id";
import * as tmux from "../../tmux";
import { formatPath } from "../../utils";
import { fail, mustParse, parseStrict, printOutput, targetSession } from "../shared";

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

export async function context(args: string[]): Promise<boolean> {
  const [command, ...rest] = args;
  switch (command) {
    case "title": {
      if (rest.length !== 2) return false;
      const { contextKeys } = mustParse(parsePath(rest[0]!));
      const { title } = mustParse(parseTitle(rest[1]!));
      await failing(() => retitleContext(contextKeys, title));
      return true;
    }
    case "adopt": {
      const p = parseStrict(rest, ["session"], []);
      if (!p || p.positional.length !== 1) return false;
      const { contextKeys } = mustParse(parsePath(p.positional[0]!));
      const session = await targetSession(p.values.session);
      await failing(() => adoptSession(session, contextKeys, getConfig().config.agent.ignoreWhenPaneRuns));
      return true;
    }
    case "move": {
      const p = parseStrict(rest, ["under"], ["top", "replace-archived"], { allowInlineDash: true });
      if (!p || p.positional.length !== 1 || (p.values.under === undefined) === !p.flags.top) return false;
      const { contextKeys } = mustParse(parsePath(p.positional[0]!));
      const dest = p.values.under !== undefined ? mustParse(parsePath(p.values.under)).contextKeys : null;
      await failing(() => moveContextTo(contextKeys, dest, { replaceArchived: p.flags["replace-archived"] }));
      return true;
    }
    case "clear": {
      const p = parseStrict(rest, ["unused-days"], ["json"]);
      if (!p || p.positional.length < 1 || p.positional.length > 2 || p.positional[0] !== "archived") return false;
      const days = p.values["unused-days"];
      if (days !== undefined && !/^\d+$/.test(days)) return false;
      const unused = days === undefined ? undefined : { days: Number(days), now: Date.now() };
      const { clearArchived, clearContexts } = await import("../../store/contexts");
      let cleared: string[][];
      if (p.positional.length === 1) {
        ({ result: cleared = [] } = await withStore({ create: false }, (db) => clearArchived(db, unused)));
      } else {
        const { contextKeys } = mustParse(parsePath(p.positional[1]!));
        const { result } = await withStore({ create: false }, (db) => {
          const outcome = clearContexts(db, contextKeys, unused);
          if ("refused" in outcome) refuse(outcome.message);
          return outcome.cleared;
        });
        if (!result) fail(`no context "${formatPath(contextKeys)}"`);
        cleared = result;
      }
      printOutput(p.flags.json, { cleared }, () => cleared.map(formatPath).join("\n"));
      return true;
    }
    case "rename": {
      const p = parseStrict(rest, [], ["replace-archived", "json"]);
      if (!p || p.flags.json || p.positional.length !== 2) return false;
      const { contextKeys } = mustParse(parsePath(p.positional[0]!));
      const { contextKey } = mustParse(parseContextKey(p.positional[1]!));
      const refused = await failing(() => renameContextKey(contextKeys, contextKey, { replaceArchived: p.flags["replace-archived"] }));
      if (refused) fail(refused.message);
      return true;
    }
    case "release": {
      const p = parseStrict(rest, ["session"], []);
      if (!p || p.positional.length > 0) return false;
      await failing(() => targetSession(p.values.session).then(releaseSession));
      return true;
    }
    case "history": {
      const p = parseStrict(rest, [], ["json"]);
      if (!p || p.positional.length !== 1) return false;
      const { contextKeys } = mustParse(parsePath(p.positional[0]!));
      const [{ readContexts }, { readHistory }] = await Promise.all([import("../../store/contexts"), import("../../store/history")]);
      const { result } = await withStore({ create: false }, (db) => historyEntries(readContexts(db).contexts, readHistory(db), contextKeys));
      if (!result) fail(`no context "${formatPath(contextKeys)}"`);
      printOutput(p.flags.json, { entries: result }, () => renderHistory(result, tmux.tildify));
      return true;
    }
    case "list": {
      const p = parseStrict(rest, [], ["json"]);
      if (!p || p.positional.length > 0) return false;
      const { readContexts } = await import("../../store/contexts");
      const { result, live } = await withStore({ create: false }, readContexts);
      const tree = contextTree(result?.contexts ?? [], result?.members ?? [], live);
      printOutput(p.flags.json, { contexts: tree }, () => renderTree(tree));
      return true;
    }
    default:
      return false;
  }
}

export const withStore = <T>(options: { create: boolean }, use: (db: Database) => T): Promise<{ result: T | undefined; live: Map<string, SessionRow> }> =>
  failing(() => usingStore(options, use));

async function failing<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) { if (error instanceof Refused) fail(error.message); throw error; }
}
