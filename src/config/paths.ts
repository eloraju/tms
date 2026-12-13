import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const HOME = homedir();

export const expandHome = (path: string) => path.replace(/^~(?=$|\/)/, HOME);

export interface ConfigLocation {
  path: string;
  /** Given via $TMS_CONFIG_PATH or `-C`. */
  given: boolean;
}

let flagPath: string | undefined;

export function setFlagPath(path: string | undefined): void {
  flagPath = path;
}

export function configLocation(env: NodeJS.ProcessEnv = process.env, flag = flagPath): ConfigLocation {
  const given = env.TMS_CONFIG_PATH || flag;
  if (given) return { path: resolve(expandHome(given)), given: true };
  return { path: join(env.XDG_CONFIG_HOME || join(HOME, ".config"), "tms", "config.json"), given: false };
}

export const configPath = (env: NodeJS.ProcessEnv = process.env, flag = flagPath) => configLocation(env, flag).path;

export const stateDir = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.XDG_STATE_HOME || join(HOME, ".local", "state"), "tms");

/** Kept separate from store/index.ts so callers can check existence without loading `bun:sqlite`. */
export const storePath = (env: NodeJS.ProcessEnv = process.env): string =>
  env.TMS_STATE_PATH ? resolve(expandHome(env.TMS_STATE_PATH)) : join(stateDir(env), "tms.db");

export const modDir = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.XDG_DATA_HOME || join(HOME, ".local", "share"), "tms", "mod");

/** Lazily opens the SQLite store (skipping `bun:sqlite` import when `!create` and file is absent). */
export async function withDb<T>(
  options: { create: boolean; env?: NodeJS.ProcessEnv },
  fn: (db: Database) => T | Promise<T>,
): Promise<T | undefined> {
  const env = options.env ?? process.env;
  if (!options.create && !existsSync(storePath(env))) return undefined;
  const { openStore } = await import("../store");
  const db = openStore(env);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}
