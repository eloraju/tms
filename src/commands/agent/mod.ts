/**
 * `tms agent mod path`: the tms binary carries the tms mod (the Claude Code mod that reports agent
 * state, in mod/). This unpacks it to tms's data dir and prints the folder, which `claude plugin`
 * installs from. The mod has the version of the tms that carries it, so after a tms upgrade the
 * same command lays the new one.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** $XDG_DATA_HOME/tms/mod, else ~/.local/share/tms/mod. */
export function modDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "tms", "mod");
}

/**
 * Makes `dir` hold exactly `files`. A folder that already does is left alone; any other (missing,
 * or from another tms version) is replaced whole. True when it wrote.
 */
export function unpack(files: Record<string, string>, dir: string): boolean {
  const isCurrent = Object.entries(files).every(([path, text]) => {
    try {
      return readFileSync(join(dir, path), "utf8") === text;
    } catch {
      return false;
    }
  });
  if (isCurrent) return false;
  if (existsSync(dir)) rmSync(dir, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return true;
}

/** `tms agent mod <command>`. False for an unknown command. */
export async function mod(args: string[]): Promise<boolean> {
  if (args[0] !== "path" || args.length > 1) return false;
  // Loaded here so the other agent commands, which run from hooks, don't carry the mod's files.
  const { MOD_FILES } = await import("./mod.generated");
  const dir = modDir();
  unpack(MOD_FILES, dir);
  console.log(dir);
  return true;
}
