import { type Metadata, validateKey, validateValue } from "../../meta";
import * as tmux from "../../tmux";
import { fail, parseArgs, targetSession } from "../shared";

export const usage = `  tms meta set <key> <value>  store a value on the session; a value of - is read from stdin
  tms meta get <key>          print a value; exits 1 when the key isn't set
  tms meta unset <key>        remove a value
  tms meta list [--json]      print the session's metadata, key=value per line
  tms meta list --all [--json]  the same for every session, session<TAB>key=value per line
  tms meta clear              remove all of the session's metadata
                              (all take --session <name>; the default is the caller's session)`;

/** `tms meta <command>`. Returns false for an unknown command. Problems print to stderr and exit 1. */
export async function meta(args: string[]): Promise<boolean> {
  const { session, json, all, rest } = parse(args);
  const [command, key, value] = rest;
  switch (command) {
    case "set": {
      if (key === undefined || value === undefined) return false;
      const stored = value === "-" ? (await Bun.stdin.text()).trim() : value;
      const problem = validateKey(key) ?? validateValue(stored);
      if (problem) fail(problem);
      await tmux.setMeta((await targetSession(session)).id, key, stored);
      return true;
    }
    case "get": {
      if (key === undefined) return false;
      if (validateKey(key)) fail(validateKey(key)!);
      const found = (await tmux.showMeta((await targetSession(session)).id))[key];
      if (found === undefined) process.exit(1);
      console.log(found);
      return true;
    }
    case "unset": {
      if (key === undefined) return false;
      if (validateKey(key)) fail(validateKey(key)!);
      await tmux.unsetMeta((await targetSession(session)).id, key);
      return true;
    }
    case "list": {
      if (all) {
        const sessions = await tmux.snapshot([]).then((s) => s.sessions);
        if (json) {
          console.log(JSON.stringify(Object.fromEntries(sessions.map((s) => [s.name, s.meta])), null, 2));
        } else {
          for (const s of sessions) for (const line of formatLines(s.meta)) console.log(`${s.name}\t${line}`);
        }
        return true;
      }
      const found = await tmux.showMeta((await targetSession(session)).id);
      if (json) console.log(JSON.stringify(found, null, 2));
      else for (const line of formatLines(found)) console.log(line);
      return true;
    }
    case "clear": {
      const { id } = await targetSession(session);
      for (const k of Object.keys(await tmux.showMeta(id))) await tmux.unsetMeta(id, k);
      return true;
    }
    default:
      return false;
  }
}

/** `key=value` lines, keys sorted. */
export function formatLines(meta: Metadata): string[] {
  return Object.keys(meta)
    .sort()
    .map((k) => `${k}=${meta[k]}`);
}

interface MetaArgs {
  session?: string;
  json: boolean;
  all: boolean;
  rest: string[];
}

/** `--session <name>` (or `--session=<name>`), `--json` and `--all` anywhere; the rest in order. */
export function parse(args: string[]): MetaArgs {
  const { values, flags, positional } = parseArgs(args, ["session"], ["json", "all"], { unknown: "keep" });
  return { ...values, ...flags, rest: positional };
}
