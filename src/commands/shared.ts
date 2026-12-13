import * as tmux from "../tmux";

type Parsed<V extends string, B extends string> = {
  values: Partial<Record<V, string>>;
  flags: Record<B, boolean>;
  positional: string[];
};

function parseFlags<V extends string, B extends string>(
  args: string[],
  valueFlags: readonly V[],
  booleanFlags: readonly B[],
  opts: { unknown: "ignore" | "keep"; strict?: boolean; allowInlineDash?: boolean },
): Parsed<V, B> | null {
  const values: Partial<Record<V, string>> = {};
  const flags = Object.fromEntries(booleanFlags.map((f) => [f, false])) as Record<B, boolean>;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    const name = match?.[1];
    if (name && (valueFlags as readonly string[]).includes(name)) {
      if (opts.strict && name in values) return null;
      const inline = match[2];
      const value = inline !== undefined ? inline : args[++i];
      if (opts.strict && (!value || (value.startsWith("--") && !(inline !== undefined && opts.allowInlineDash)))) return null;
      if (value) values[name as V] = value;
    } else if (name && match[2] === undefined && (booleanFlags as readonly string[]).includes(name)) {
      flags[name as B] = true;
    } else if (!name || opts.unknown === "keep") {
      positional.push(arg);
    }
  }
  return { values, flags, positional };
}

export const parseArgs = <V extends string, B extends string>(
  args: string[],
  valueFlags: readonly V[],
  booleanFlags: readonly B[],
  { unknown }: { unknown: "ignore" | "keep" },
): Parsed<V, B> => parseFlags(args, valueFlags, booleanFlags, { unknown })!;

export const parseStrict = <V extends string, B extends string>(
  args: string[],
  valueFlags: readonly V[],
  booleanFlags: readonly B[],
  opts?: { allowInlineDash?: boolean },
): Parsed<V, B> | null => parseFlags(args, valueFlags, booleanFlags, { unknown: "keep", strict: true, ...opts });

export function fail(message: string): never {
  console.error(`tms: ${message}`);
  process.exit(1);
}

export function mustParse<T extends object>(parsed: T | { problem: string }): T {
  if ("problem" in parsed) fail(parsed.problem);
  return parsed;
}

/** Prints JSON or rendered text via `console.log` (synchronous so piped output isn't cut off on exit). */
export function printOutput(json: boolean, data: unknown, render: () => string): void {
  if (json) console.log(JSON.stringify(data, null, 2));
  else {
    const text = render();
    if (text) console.log(text.endsWith("\n") ? text.slice(0, -1) : text);
  }
}

export async function targetSession(sessionFlag: string | undefined, env = process.env): Promise<tmux.SessionRef> {
  if (sessionFlag !== undefined) return (await tmux.sessionByName(sessionFlag)) ?? fail(`no session "${sessionFlag}"`);
  return (await tmux.currentSession(env)) ?? fail("not in tmux (pass --session <name>)");
}
