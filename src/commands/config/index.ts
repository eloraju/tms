import { existsSync } from "node:fs";
import { getConfig } from "../../config";

export const usage = `  tms config path             print where the config file is read from
  tms config check            validate the config file; exits 1 if it can't be used
  tms config show             print the config in effect, defaults filled in`;

/** Takes `-C <path>`, `--configuration-path <path>` or `--configuration-path=<path>` off the front of argv. */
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

/** `tms config <command>`. Returns false for an unknown command. */
export async function config(args: string[]): Promise<boolean> {
  const loaded = getConfig();
  switch (args[0]) {
    case "path":
      console.log(loaded.path);
      return true;
    case "check":
      if (loaded.warning) {
        console.error(loaded.warning);
        process.exit(1);
      }
      console.log(existsSync(loaded.path) ? `${loaded.path}: ok` : `no config at ${loaded.path}; using defaults`);
      return true;
    case "show":
      if (loaded.warning) console.error(`warning: ${loaded.warning}`);
      console.log(JSON.stringify(loaded.config, null, 2));
      return true;
    default:
      return false;
  }
}
