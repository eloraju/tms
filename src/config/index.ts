import { readFileSync } from "node:fs";
import schema from "../../schema/config.schema.json";
import { errorMessage } from "../utils";
import { configLocation, expandHome, setFlagPath, type ConfigLocation } from "./paths";
import { validate } from "./validate.generated.js";

export * from "./paths";

export type SortKey = "lastAttached" | "activity" | "name";
export type ViewName = "sessions" | "contexts";
export type AgentStateName = "waiting" | "done" | "running" | "idle";
export type ReportedState = AgentStateName | "clear";

export const SORT_LABELS: Record<SortKey, string> = { lastAttached: "last attached", activity: "last activity", name: "name" };
export const SEARCH_KEYS = { down: ["ctrl+n", "down"], up: ["ctrl+p", "up"] } satisfies Record<string, string[]>;

export type Action =
  | "down" | "up" | "top" | "bottom" | "select" | "search" | "sort"
  | "toggleView" | "sessionsView" | "contextsView"
  | "collapse" | "expand" | "narrow" | "widen" | "resetScope"
  | "togglePreview" | "previewDown" | "previewUp"
  | "kill" | "rename" | "toggleSelection" | "move" | "newContext" | "newSession"
  | "quit" | "back" | "confirm" | "help";

export interface StateStyle { icon: string; color: string; bold: boolean; showAge: boolean; colorName: boolean; showTasks: boolean }
export interface Resolver { command: string; source?: string; timeoutMs?: number }

export interface Config {
  views: ViewName[];
  sessions: { sortOrder: SortKey[]; excludeCurrentSession: boolean; pinNeedsMe: boolean };
  statusBar: { enabled: boolean; format: string };
  newSession: { directory: string; startIn: "default" | "highlighted"; switch: boolean };
  preview: { debounceMs: number; historyLines: number; scrollLines: number };
  keys: Record<Action, string[]>;
  agent: {
    states: Record<AgentStateName, StateStyle>;
    ignoreWhenPaneRuns: string[];
    resolverTimeoutMs: number;
    resolvers: Partial<Record<ReportedState, Resolver[]>>;
  };
  theme: { accent: string; dim: string; border: string; selectedBg: string; match: string; heading: string; current: string; error: string };
}

export interface LoadedConfig { config: Config; path: string; warning: string | null }

let loaded: LoadedConfig | null = null;
export function setConfigFlag(path: string): void { setFlagPath(path); loaded = null; }

export function parseConfig(text: string | null, path: string): LoadedConfig {
  if (text === null) return { config: withDefaults({}), path, warning: null };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { return fallback(path, `not valid JSON (${errorMessage(e)})`); }
  const config = structuredClone(raw);
  if (!validate(config)) return fallback(path, describeErrors(validate.errors ?? []));
  return { config: finish(config as Config), path, warning: null };
}

export function loadConfig({ path, given }: ConfigLocation = configLocation()): LoadedConfig {
  try { return parseConfig(readFileSync(path, "utf8"), path); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return fallback(path, `can't be read (${errorMessage(e)})`);
    return given ? fallback(path, "doesn't exist") : parseConfig(null, path);
  }
}

export const getConfig = (): LoadedConfig => (loaded ??= loadConfig());

const fallback = (path: string, problem: string): LoadedConfig => ({
  config: withDefaults({}), path, warning: `config ${path} ${problem}; using defaults`,
});

function withDefaults(raw: object): Config {
  const config = structuredClone(raw);
  if (!validate(config)) throw new Error(`built-in defaults don't match the schema: ${describeErrors(validate.errors ?? [])}`);
  return finish(config as Config);
}

const STATE_DEFAULTS = schema.properties.agent.properties.states.properties;

function finish(config: Config): Config {
  config.newSession.directory = expandHome(config.newSession.directory);
  for (const action of Object.keys(config.keys) as Action[]) {
    config.keys[action] = config.keys[action].map((key) => (key === "space" ? " " : key));
  }
  for (const state of ["waiting", "done", "running", "idle"] as const) {
    config.agent.states[state] = { ...STATE_DEFAULTS[state].default, ...config.agent.states[state] };
  }
  return config;
}

interface SchemaError { instancePath: string; message?: string; params: Record<string, unknown> }

function describeErrors(errors: SchemaError[]): string {
  const unique = [...new Set(errors.map((e) => {
    const where = e.instancePath || "/";
    if (e.params.additionalProperty) return `${where}: unknown key "${e.params.additionalProperty}"`;
    if (e.params.missingProperty) return `${where}: missing "${e.params.missingProperty}"`;
    if (Array.isArray(e.params.allowedValues)) return `${where}: must be one of ${e.params.allowedValues.map((v) => JSON.stringify(v)).join(", ")}`;
    return `${where}: ${e.message}`;
  }))];
  return `has errors: ${unique.slice(0, 3).join("; ")}${unique.length > 3 ? ` (and ${unique.length - 3} more)` : ""}`;
}

export const VIEW_ACTIONS = { sessions: "sessionsView", contexts: "contextsView" } as const satisfies Record<ViewName, Action>;

export function viewForAction(config: Config, action: Action): ViewName | null {
  const view = (Object.keys(VIEW_ACTIONS) as ViewName[]).find((v) => VIEW_ACTIONS[v] === action);
  return view && config.views.includes(view) ? view : null;
}
