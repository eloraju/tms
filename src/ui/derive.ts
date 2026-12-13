import { createContext, useContext } from "react";
import type { Config, SortKey, ViewName } from "../config";
import { needsMe, pinOrder, type NeedyPane, type Pins } from "../needs";
import type { StoreRefusal } from "../store/contexts";
import type { Remembered } from "../store/picker";
import type * as tmux from "../tmux";
import { fitScopeTitle, MARK } from "./heading";
import { filterSessions, sortSessions, type Match } from "./list";
import {
  buildTree, contextsInside, cursorIndex, filterDestinations, filterInScope, groupIds, keyLine, meets,
  scopeNode, visibleRows, withoutContext, type DestinationRow, type GroupNode, type KeyLine, type Row,
} from "./tree";
import { initialTree, selectedOf, type Selection, type TreeState } from "./tree-state";

export type Result = { type: "switch"; name: string; pane?: string; resetScope?: true } | { type: "create"; name: string } | null;
export interface PickerSession extends tmux.Session { context: readonly string[] }
export interface Data {
  sessions: PickerSession[]; current: string | null;
  titles: ReadonlyMap<string, string>; contexts: ReadonlySet<string>;
}
export interface Props {
  config: Config; warning: string | null; initial: Data; remembered: Remembered;
  reload: () => Promise<Data>;
  remember: (patch: Partial<Remembered>) => Promise<void>;
  move: (session: tmux.SessionRef, destination: readonly string[]) => Promise<void>;
  createContext: (sessions: readonly tmux.SessionRef[], path: readonly string[], title: string | null, options: { replaceArchived: boolean }) => Promise<StoreRefusal | null>;
  edit: {
    title(path: readonly string[], title: string | null): Promise<void>;
    rename(path: readonly string[], contextKey: string, options?: { replaceArchived?: boolean }): Promise<StoreRefusal | null>;
  };
  moveContext: (path: readonly string[], destination: readonly string[], options: { replaceArchived: boolean }) => Promise<void>;
  onExit: (result: Result) => void;
}
export type Subject =
  | { kind: "sessions"; sessions: tmux.SessionRef[]; shown: string; selection: boolean }
  | { kind: "context"; path: readonly string[]; shown: string };
export type PromptSpec =
  | { type: "rename"; target: string }
  | { type: "newSession"; directory: string }
  | { type: "contextTitle"; path: string[]; current: string | null }
  | { type: "contextKey"; path: string[] }
  | { type: "newContextKey"; ids: readonly string[]; place: readonly string[] }
  | { type: "newContextTitle"; ids: readonly string[]; place: readonly string[]; contextKey: string; replaceArchived: boolean };
export type ChoiceSpec = { type: "editContext"; path: string[] } | { type: "confirmKill"; target: string; then?: string };
export type PromptMode = { kind: "prompt"; spec: PromptSpec; value: string; error: string | null; busy: boolean };
export type ChoiceMode = { kind: "choice"; spec: ChoiceSpec };
export type DestinationMode = { kind: "destination"; subject: Subject; cursorId: string; query: string; searching: boolean; busy: boolean };
export type Mode = { kind: "nav" } | { kind: "search" } | { kind: "help" } | PromptMode | ChoiceMode | DestinationMode;

export interface Ui {
  data: Data; view: ViewName; sortKey: SortKey; mode: Mode; query: string; sessionsCursor: number;
  tree: TreeState; preview: boolean; scope: readonly string[]; selection: Selection; message: string | null;
}
export interface Derived {
  matches: Match<PickerSession>[]; sessionsIndex: number; rows: Row[]; tree: GroupNode; scope: readonly string[];
  outside: boolean; expanded: ReadonlySet<string>; treeIndex: number; treeRow: Row | undefined;
  highlighted: tmux.Session | undefined; selected: PickerSession[]; destinations: DestinationRow[];
  firstDestination: string | undefined; keyLine: KeyLine; needy: NeedyPane[];
}

export const ConfigContext = createContext<Config>(null as unknown as Config);
export const useConfig = () => useContext(ConfigContext);
export const filtering = (ui: Pick<Ui, "view" | "query">) => ui.view === "contexts" && ui.query !== "";
const buildContextTree = (data: Data): GroupNode =>
  buildTree(data.sessions.map((s) => ({ ...s, group: [...s.context] })), { titles: data.titles });

export function initialUi(data: Data, config: Config, warning: string | null, remembered: Remembered): Ui {
  return {
    data, view: config.views[0]!, sortKey: config.sessions.sortOrder[0]!, mode: { kind: "nav" }, query: "", sessionsCursor: 0,
    tree: initialTree(scopeNode(buildContextTree(data), remembered.scope), data.current),
    preview: remembered.preview, scope: remembered.scope, selection: [], message: warning,
  };
}

export function derive(ui: Ui, config: Config): Derived {
  const needy = needsMe(ui.data.sessions);
  const pins: Pins | undefined = config.sessions.pinNeedsMe ? pinOrder(needy) : undefined;
  const visible = config.sessions.excludeCurrentSession ? ui.data.sessions.filter((s) => s.name !== ui.data.current) : ui.data.sessions;
  const matches = filterSessions(sortSessions(visible, ui.sortKey, pins), ui.query);
  const sessionsIndex = Math.min(ui.sessionsCursor, Math.max(matches.length - 1, 0));

  const whole = buildContextTree(ui.data);
  const built = scopeNode(whole, ui.scope);
  const { tree: root, outside } = filtering(ui) ? filterInScope(whole, ui.scope, ui.query) : { tree: built, outside: false };
  const expanded = filtering(ui) ? new Set(groupIds(root)) : ui.tree.expanded;
  const rows = visibleRows(root, expanded);
  const cursorAt = rows.findIndex((r) => r.node.id === ui.tree.cursorId);
  const fallback = filtering(ui) ? rows.findIndex((r) => r.node.kind === "session") : 0;
  const treeIndex = Math.max(cursorAt >= 0 ? cursorAt : fallback, 0);
  const treeRow = rows[treeIndex];
  const highlighted = ui.view === "sessions" ? matches[sessionsIndex]?.session : treeRow?.node.kind === "session" ? treeRow.node.session : undefined;

  let step: { rows: DestinationRow[]; first: string | undefined };
  if (ui.mode.kind === "destination" && ui.mode.subject.kind === "context") {
    const { path } = ui.mode.subject;
    const filtered = filterDestinations(withoutContext(whole, path), ui.mode.query, "top level");
    step = { ...filtered, rows: filtered.rows.map((row) => ({ ...row, meets: meets(whole, ui.data.contexts, path, row.path) })) };
  } else {
    step = filterDestinations(whole, ui.mode.kind === "destination" ? ui.mode.query : "", "no context");
  }

  let line: KeyLine = { kind: "none" };
  if (ui.mode.kind === "prompt" && ui.mode.spec.type === "contextKey") {
    const parent = ui.mode.spec.path.slice(0, -1);
    line = keyLine(ui.mode.value, parent, ui.mode.spec.path.at(-1)!, contextsInside(whole, ui.data.contexts, parent));
  } else if (ui.mode.kind === "prompt" && ui.mode.spec.type === "newContextKey") {
    line = keyLine(ui.mode.value, ui.mode.spec.place, null, contextsInside(whole, ui.data.contexts, ui.mode.spec.place));
  }

  return {
    matches, sessionsIndex, rows, tree: built, scope: built.path, outside, expanded, treeIndex, treeRow, highlighted,
    selected: selectedOf(ui.selection, ui.data.sessions), destinations: step.rows, firstDestination: step.first, keyLine: line, needy,
  };
}

export const subjectContext = (mode: DestinationMode, data: Data): readonly string[] =>
  mode.subject.kind === "context" ? mode.subject.path.slice(0, -1) : (data.sessions.find((s) => s.name === mode.subject.shown)?.context ?? []);

export function destinationIndex({ destinations: rows, firstDestination: first }: Pick<Derived, "destinations" | "firstDestination">, mode: DestinationMode, data: Data): number {
  if (first !== undefined && !rows.some((row) => row.id === mode.cursorId)) return rows.findIndex((row) => row.id === first);
  return cursorIndex(rows, mode.cursorId, subjectContext(mode, data));
}

export const TITLE_MARGIN = 4;

export function scopeTitle(scope: readonly string[], titles: ReadonlyMap<string, string>, selected: number, outside: number, columns: number): string {
  const counts = [...(selected > 0 ? [`${selected} selected`] : []), ...(outside > 0 ? [`${outside} outside need${outside === 1 ? "s" : ""} you`] : [])].join(MARK);
  const suffix = counts === "" ? undefined : MARK + counts;
  const text = fitScopeTitle({ path: scope, title: titles.get(scope.join("/")), suffix }, columns);
  return text ? ` ${text === suffix ? counts : text} ` : "";
}
