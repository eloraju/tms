import * as tmux from "../tmux";

/**
 * Parses `--name value`, `--name=value` (value flags) and `--name` (boolean flags) anywhere in the
 * arguments; everything else is positional. An empty value counts as not given.
 *
 * Every caller chooses what happens to an unknown `--flag`:
 * - `"ignore"` drops it, so hooks written for a newer tms still work with an older one (as long as
 *   the state comes before any unknown flag's value).
 * - `"keep"` leaves it a positional argument, so a typed value such as `--wip` reaches the
 *   command. A value that is itself a declared flag is still read as that flag.
 */
export function parseArgs<V extends string, B extends string>(
  args: string[],
  valueFlags: readonly V[],
  booleanFlags: readonly B[],
  { unknown }: { unknown: "ignore" | "keep" },
): { values: Partial<Record<V, string>>; flags: Record<B, boolean>; positional: string[] } {
  const values: Partial<Record<V, string>> = {};
  const flags = Object.fromEntries(booleanFlags.map((f) => [f, false])) as Record<B, boolean>;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    const name = match?.[1];
    if (name && (valueFlags as readonly string[]).includes(name)) {
      const value = match[2] ?? args[++i];
      if (value) values[name as V] = value;
    } else if (name && match[2] === undefined && (booleanFlags as readonly string[]).includes(name)) {
      flags[name as B] = true;
    } else if (!name || unknown === "keep") {
      positional.push(arg);
    }
  }
  return { values, flags, positional };
}

/** Prints `tms: <message>` to stderr and exits 1. */
export function fail(message: string): never {
  console.error(`tms: ${message}`);
  process.exit(1);
}

/** The session named by `--session`, else the caller's session; a missing one is an error. */
export async function targetSession(
  sessionFlag: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<tmux.SessionRef> {
  if (sessionFlag !== undefined) return (await tmux.sessionByName(sessionFlag)) ?? fail(`no session "${sessionFlag}"`);
  return (await tmux.currentSession(env)) ?? fail("not in tmux (pass --session <name>)");
}
