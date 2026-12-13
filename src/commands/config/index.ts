import { existsSync } from "node:fs";
import { getConfig } from "../../config";

export const usage = `  tms config path             print where the config file is read from
  tms config check            validate the config file; exits 1 if it can't be used
  tms config show             print the config in effect, defaults filled in`;

export function takeConfigFlag(argv: string[]): { path?: string; rest: string[] } {
  const [first, second] = argv;
  if (first === "-C" || first === "--configuration-path") {
    if (!second) throw new Error(`${first} needs a path`);
    return { path: second, rest: argv.slice(2) };
  }
  if (first?.startsWith("--configuration-path=")) {
    const path = first.slice("--configuration-path=".length);
    if (!path) throw new Error("--configuration-path needs a path");
    return { path, rest: argv.slice(1) };
  }
  return { rest: argv };
}

export async function config(args: string[]): Promise<boolean> {
  const loaded = getConfig();
  if (args[0] === "path") return console.log(loaded.path), true;
  if (args[0] === "check") {
    if (loaded.warning) { console.error(loaded.warning); process.exit(1); }
    return console.log(existsSync(loaded.path) ? `${loaded.path}: ok` : `no config at ${loaded.path}; using defaults`), true;
  }
  if (args[0] === "show") {
    if (loaded.warning) console.error(`warning: ${loaded.warning}`);
    return console.log(JSON.stringify(loaded.config, null, 2)), true;
  }
  return false;
}
