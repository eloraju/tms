import { type Metadata, validateKey, validateValue } from "../../meta";
import * as tmux from "../../tmux";
import { fail, parseArgs, printOutput, targetSession } from "../shared";

export const usage = `  tms meta set <key> <value>  store a value on the session; a value of - is read from stdin
  tms meta get <key>          print a value; exits 1 when the key isn't set
  tms meta unset <key>        remove a value
  tms meta list [--json]      print the session's metadata, key=value per line
  tms meta list --all [--json]  the same for every session, session<TAB>key=value per line
  tms meta clear              remove all of the session's metadata
                              (all take --session <name>; the default is the caller's session)`;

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
      const err = validateKey(key);
      if (err) fail(err);
      const found = (await tmux.showMeta((await targetSession(session)).id))[key];
      if (found === undefined) process.exit(1);
      console.log(found);
      return true;
    }
    case "unset": {
      if (key === undefined) return false;
      const err = validateKey(key);
      if (err) fail(err);
      await tmux.unsetMeta((await targetSession(session)).id, key);
      return true;
    }
    case "list": {
      if (all) {
        const sessions = (await tmux.snapshot([])).sessions;
        printOutput(json, Object.fromEntries(sessions.map((s) => [s.name, s.meta])), () =>
          sessions.flatMap((s) => formatLines(s.meta).map((line) => `${s.name}\t${line}`)).join("\n"),
        );
      } else {
        const found = await tmux.showMeta((await targetSession(session)).id);
        printOutput(json, found, () => formatLines(found).join("\n"));
      }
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

export const formatLines = (meta: Metadata): string[] => Object.keys(meta).sort().map((k) => `${k}=${meta[k]}`);

export function parse(args: string[]) {
  const { values, flags, positional } = parseArgs(args, ["session"], ["json", "all"], { unknown: "keep" });
  return { ...values, ...flags, rest: positional };
}
