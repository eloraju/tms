import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import schema from "../../schema/config.schema.json";
import { claimedKeys } from "../keys";
import { validate } from "./validate.generated.js";

export const HOME = homedir();

/** Expands a leading `~` to the home directory. */
export const expandHome = (path: string) => path.replace(/^~(?=$|\/)/, HOME);

export type SortKey = "lastAttached" | "activity" | "name";

/** A view as named in the config: `groups` is the auto-groups view. */
export type ViewName = "list" | "tree" | "groups" | "contexts";

export const SORT_LABELS: Record<SortKey, string> = {
  lastAttached: "last attached",
  activity: "last activity",
  name: "name",
};

/** Keys that move the cursor while the search input is open. Typing owns every other key there. */
export const SEARCH_KEYS = {
  down: ["ctrl+n", "down"],
  up: ["ctrl+p", "up"],
} satisfies Record<string, string[]>;

export type Action =
  | "down"
  | "up"
  | "top"
  | "bottom"
  | "select"
  | "search"
  | "sort"
  | "toggleView"
  | "listView"
  | "treeView"
  | "groupsView"
  | "contextsView"
  | "collapse"
  | "expand"
  | "previewDown"
  | "previewUp"
  | "kill"
  | "rename"
  | "newSession"
  | "quit"
  | "back"
  | "confirm"
  | "help";

export type AgentStateName = "waiting" | "done" | "running" | "idle";
export type ReportedState = AgentStateName | "clear";

export interface StateStyle {
  icon: string;
  color: string;
  bold: boolean;
  showAge: boolean;
  colorName: boolean;
  showTasks: boolean;
}

export interface Resolver {
  command: string;
  source?: string;
  timeoutMs?: number;
}

/** The config after defaults are filled in: every key present. Mirrors schema/config.schema.json. */
export interface Config {
  views: ViewName[];
  tree: { reposRoot: string; skipDirs: string[]; foldWorktrees: boolean; inlineSingleSessionGroups: boolean };
  list: { sortOrder: SortKey[]; excludeCurrentSession: boolean; pinNeedsMe: boolean };
  autoGroups: { prefixes: string[] };
  statusBar: { enabled: boolean; format: string };
  newSession: { directory: string; startIn: "default" | "highlighted"; switch: boolean };
  preview: { debounceMs: number; historyLines: number; scrollLines: number };
  keys: Record<Action, string[]>;
  hotkeys: { enabled: boolean; pool: string };
  agent: {
    states: Record<AgentStateName, StateStyle>;
    ignoreWhenPaneRuns: string[];
    resolverTimeoutMs: number;
    resolvers: Partial<Record<ReportedState, Resolver[]>>;
  };
  theme: {
    accent: string;
    dim: string;
    border: string;
    selectedBg: string;
    match: string;
    current: string;
    error: string;
  };
}

export interface LoadedConfig {
  config: Config;
  /** Where the config was read from, or would be. */
  path: string;
  /** Set when the file couldn't be used; the config is then all defaults. */
  warning: string | null;
}

export interface ConfigLocation {
  path: string;
  /** Given with $TMS_CONFIG_PATH or `-C`. A missing default file just means defaults; a missing given one is a mistake. */
  given: boolean;
}

/** The path given with `-C` / `--configuration-path`. */
let flagPath: string | undefined;

/** Records the path given with `-C` / `--configuration-path`. Call before the config is first loaded. */
export function setConfigFlag(path: string): void {
  flagPath = path;
  loaded = null;
}

/**
 * $TMS_CONFIG_PATH, else the path given with `-C`, else $XDG_CONFIG_HOME/tms/config.json, else
 * ~/.config/tms/config.json. A given path is resolved against the working directory.
 */
export function configLocation(env: NodeJS.ProcessEnv = process.env, flag = flagPath): ConfigLocation {
  const given = env.TMS_CONFIG_PATH || flag;
  if (given) return { path: resolve(expandHome(given)), given: true };
  return { path: join(env.XDG_CONFIG_HOME || join(HOME, ".config"), "tms", "config.json"), given: false };
}

export const configPath = (env: NodeJS.ProcessEnv = process.env, flag = flagPath) => configLocation(env, flag).path;

/** $XDG_STATE_HOME/tms, else ~/.local/state/tms: logs. */
export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_STATE_HOME || join(HOME, ".local", "state"), "tms");
}

/**
 * Validates config file text and fills in defaults. `null` text (no file) gives the defaults.
 * A file that isn't valid JSON or doesn't match the schema also gives the defaults, plus a warning.
 */
export function parseConfig(text: string | null, path: string): LoadedConfig {
  if (text === null) return { config: withDefaults({}), path, warning: null };

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fallback(path, `not valid JSON (${e instanceof Error ? e.message : e})`);
  }
  // The validator fills defaults in place, so it gets its own copy.
  const config = structuredClone(raw);
  if (!validate(config)) return fallback(path, describeErrors(validate.errors ?? []));
  const problem = crossCheck(raw, config as Config);
  if (problem) return fallback(path, `has errors: ${problem}`);
  return { config: finish(config as Config), path, warning: null };
}

/** What the schema can't say: `groups` listed in `views` needs prefixes. Only an explicit `views` counts. */
function crossCheck(raw: unknown, config: Config): string | null {
  const explicit = typeof raw === "object" && raw !== null && "views" in raw;
  if (explicit && config.views.includes("groups") && config.autoGroups.prefixes.length === 0) {
    return '/views: "groups" needs autoGroups.prefixes';
  }
  return null;
}

/** Reads and parses the config file. A missing file isn't an error, unless its path was given. */
export function loadConfig({ path, given }: ConfigLocation = configLocation()): LoadedConfig {
  let text: string | null;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      return fallback(path, `can't be read (${e instanceof Error ? e.message : e})`);
    }
    if (given) return fallback(path, "doesn't exist");
    text = null;
  }
  return parseConfig(text, path);
}

let loaded: LoadedConfig | null = null;

/** The config for this run, loaded on first use. */
export function getConfig(): LoadedConfig {
  return (loaded ??= loadConfig());
}

function fallback(path: string, problem: string): LoadedConfig {
  return {
    config: withDefaults({}),
    path,
    warning: `config ${path} ${problem}; using defaults`,
  };
}

function withDefaults(raw: object): Config {
  const config = structuredClone(raw);
  if (!validate(config)) throw new Error(`built-in defaults don't match the schema: ${describeErrors(validate.errors ?? [])}`);
  return finish(config as Config);
}

const STATE_DEFAULTS = schema.properties.agent.properties.states.properties;

/** What the schema's defaults can't do: expand `~`, and fill partly given state styles. */
function finish(config: Config): Config {
  config.tree.reposRoot = expandHome(config.tree.reposRoot);
  config.newSession.directory = expandHome(config.newSession.directory);
  for (const state of ["waiting", "done", "running", "idle"] as const) {
    config.agent.states[state] = { ...STATE_DEFAULTS[state].default, ...config.agent.states[state] };
  }
  return config;
}

interface SchemaError {
  instancePath: string;
  message?: string;
  params: Record<string, unknown>;
}

/** The first few problems, as `/keys: unknown key "jump"`. */
function describeErrors(errors: SchemaError[]): string {
  const lines = errors.map((e) => {
    const where = e.instancePath || "/";
    if (e.params.additionalProperty) return `${where}: unknown key "${e.params.additionalProperty}"`;
    if (e.params.missingProperty) return `${where}: missing "${e.params.missingProperty}"`;
    if (Array.isArray(e.params.allowedValues)) {
      return `${where}: must be one of ${e.params.allowedValues.map((v) => JSON.stringify(v)).join(", ")}`;
    }
    return `${where}: ${e.message}`;
  });
  const unique = [...new Set(lines)];
  const shown = unique.slice(0, 3).join("; ");
  return `has errors: ${shown}${unique.length > 3 ? ` (and ${unique.length - 3} more)` : ""}`;
}

/** The views `toggleView` cycles through: `views`, less `groups` while no prefixes are configured. */
export function viewCycle(config: Config): ViewName[] {
  if (config.autoGroups.prefixes.length > 0) return config.views;
  return config.views.filter((v) => v !== "groups");
}

/** The action that goes straight to each view. */
export const VIEW_ACTIONS = {
  list: "listView",
  tree: "treeView",
  groups: "groupsView",
  contexts: "contextsView",
} as const satisfies Record<ViewName, Action>;

/** Where an action that goes straight to a view leads: null for other actions and views out of the cycle. */
export function viewForAction(config: Config, action: Action): ViewName | null {
  const view = (Object.keys(VIEW_ACTIONS) as ViewName[]).find((v) => VIEW_ACTIONS[v] === action);
  return view && viewCycle(config).includes(view) ? view : null;
}

/**
 * Jump keys, handed out in this order to the sessions on screen. Keys the navigation key map
 * already uses (or that start one of its sequences, like `g` for `gg`) are skipped.
 */
export function hotkeysFor(config: Config): string[] {
  if (!config.hotkeys.enabled) return [];
  // `confirm` only applies while confirming a kill, when jump keys are off anyway.
  const { confirm, ...navigation } = config.keys;
  const claimed = claimedKeys(navigation);
  return [...new Set(config.hotkeys.pool)].filter((k) => !claimed.has(k));
}
