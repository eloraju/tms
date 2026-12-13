/**
 * In-process harness for driving `src/ui/actions.ts` and `src/ui/derive.ts` without React, OpenTUI,
 * or tmux. Supports both real SQLite stores (wired to `src/domain/context-ops.ts`, `src/store/contexts.ts`,
 * and `src/store/picker.ts`) and pure in-memory fakes.
 */
import type { ScrollBoxRenderable } from "@opentui/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig, SORT_LABELS, type Config } from "../../src/config";
import { withDb } from "../../src/config/paths";
import { contextTree, historyEntries, parsePath, renderHistory, renderTree } from "../../src/contexts";
import * as contextOps from "../../src/domain/context-ops";
import { needyOutside } from "../../src/needs";
import type { SessionRow } from "../../src/session-id";
import { openStore, storePath } from "../../src/store";
import { readContexts } from "../../src/store/contexts";
import { readHistory, type AgentSessionRunning } from "../../src/store/history";
import { NOTHING_REMEMBERED, readRemembered, remember, type Remembered } from "../../src/store/picker";
import type * as tmux from "../../src/tmux";
import { inOrder, read, readStore, type Sources } from "../../src/tui";
import { createActions, type TmuxOps } from "../../src/ui/actions";
import {
  derive, destinationIndex, initialUi, scopeTitle, TITLE_MARGIN,
  type Data, type Derived, type Props, type Result, type Ui,
} from "../../src/ui/derive";
import { footerText } from "../../src/ui/Footer";
import { fitHeading, MARK } from "../../src/ui/heading";
import { destinationTitle, meetingLine } from "../../src/ui/tree";
import { errorMessage, formatPath } from "../../src/utils";

const MARK_PREFIX = "● ";

const TMUX_KEY_MAP: Record<string, string> = {
  Enter: "return",
  Escape: "escape",
  Space: " ",
  BSpace: "backspace",
  Tab: "tab",
  Up: "up",
  Down: "down",
  Left: "left",
  Right: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  DC: "delete",
  IC: "insert",
};

const NATIVE_NAMED = new Set([
  "return", "escape", "tab", "backspace", "delete", "insert", "space",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);

function normalizeKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const key of keys) {
    if (key in TMUX_KEY_MAP) {
      out.push(TMUX_KEY_MAP[key]!);
    } else if (/^C-.$/i.test(key)) {
      out.push(`ctrl+${key.slice(2).toLowerCase()}`);
    } else if (key === "space") {
      out.push(" ");
    } else if (key.startsWith("ctrl+") || key.startsWith("meta+") || NATIVE_NAMED.has(key) || key.length <= 1) {
      out.push(key);
    } else {
      for (const ch of key) out.push(ch);
    }
  }
  return out;
}

function splitPath(path: string | readonly string[]): string[] {
  if (Array.isArray(path)) return [...path];
  const parsed = parsePath(path as string);
  if ("problem" in parsed) throw new Error(parsed.problem);
  return parsed.contextKeys;
}

export interface FakeSessionOptions {
  path?: string;
  activity?: number;
  lastAttached?: number;
  attached?: boolean;
  agent?: tmux.Agent | null;
  tmsId?: string;
  runningAgents?: Omit<AgentSessionRunning, "sessionName">[];
}

interface FakeSessionRecord extends tmux.Session {
  runningAgents: Omit<AgentSessionRunning, "sessionName">[];
}

const makeAgents = (pane: string, agent: tmux.Agent | null): tmux.PaneAgent[] =>
  agent ? [{ pane, ...agent, why: "", sessionId: "", configDir: "", mod: "" }] : [];

export class FakeWorld {
  readonly dir: string;
  readonly env: NodeJS.ProcessEnv;
  private sessions = new Map<string, FakeSessionRecord>();
  private nextId = 1;
  private nextTmsId = 1;

  constructor(label = "tms-ui") {
    this.dir = mkdtempSync(join(tmpdir(), `${label}-`));
    this.env = { ...process.env, XDG_STATE_HOME: join(this.dir, "state"), TMUX: "fake,0,0" };
    delete this.env.TMS_STATE_PATH;
    delete this.env.TMS_CONFIG_PATH;
  }

  addSession(name: string, opts: FakeSessionOptions = {}): FakeSessionRecord {
    const existing = this.sessions.get(name);
    if (existing) return existing;
    const now = Math.floor(Date.now() / 1000);
    const num = this.nextId++;
    const id = `$${num}`;
    const agent = opts.agent ?? null;
    const record: FakeSessionRecord = {
      id,
      tmsId: opts.tmsId ?? "",
      name,
      attached: opts.attached ?? false,
      activity: opts.activity ?? now,
      lastAttached: opts.lastAttached ?? now,
      path: opts.path ?? "/tmp",
      agent,
      agents: makeAgents(`%${num}`, agent),
      meta: {},
      runningAgents: opts.runningAgents ? [...opts.runningAgents] : [],
    };
    this.sessions.set(name, record);
    return record;
  }

  hasSession(name: string): boolean {
    return this.sessions.has(name);
  }

  killSession(name: string): void {
    if (!this.sessions.delete(name)) throw new Error(`can't find session: ${name}`);
  }

  renameSession(from: string, to: string): void {
    const rec = this.sessions.get(from);
    if (!rec) throw new Error(`can't find session: ${from}`);
    if (this.sessions.has(to)) throw new Error(`duplicate session: ${to}`);
    this.sessions.delete(from);
    rec.name = to;
    this.sessions.set(to, rec);
  }

  setAgent(name: string, agent: tmux.Agent | null): void {
    const rec = this.sessions.get(name);
    if (!rec) throw new Error(`no session "${name}"`);
    rec.agent = agent;
    rec.agents = makeAgents(`%${rec.id.slice(1)}`, agent);
  }

  setRunningAgents(name: string, running: Omit<AgentSessionRunning, "sessionName">[]): void {
    const rec = this.sessions.get(name);
    if (!rec) throw new Error(`no session "${name}"`);
    rec.runningAgents = [...running];
  }

  getTmsId(name: string): string {
    return this.sessions.get(name)?.tmsId ?? "";
  }

  setTmsId(name: string, tmsId: string): void {
    const rec = this.sessions.get(name);
    if (!rec) throw new Error(`no session "${name}"`);
    rec.tmsId = tmsId;
  }

  sessionRef(name: string): tmux.SessionRef {
    const rec = this.sessions.get(name);
    if (!rec) throw new Error(`no session "${name}"`);
    return { id: rec.id, name: rec.name };
  }

  deps(): contextOps.Deps {
    return {
      env: this.env,
      tmux: {
        ensureTmsId: async (session: string) => {
          const rec = this.sessions.get(session);
          if (!rec) throw new Error(`no session "${session}"`);
          if (!rec.tmsId) rec.tmsId = `tms-id-${this.nextTmsId++}`;
          return rec.tmsId;
        },
        tmsIdOf: async (session: tmux.SessionRef) => {
          const rec = [...this.sessions.values()].find((s) => s.id === session.id);
          return rec ? rec.tmsId : null;
        },
        runningAgentSessionsIn: async (sessionId: string) => {
          const rec = [...this.sessions.values()].find((s) => s.id === sessionId);
          return rec ? [...rec.runningAgents] : [];
        },
        liveSessionsByTmsId: async () => {
          const map = new Map<string, SessionRow>();
          for (const rec of this.sessions.values()) {
            if (rec.tmsId) map.set(rec.tmsId, { id: rec.id, name: rec.name, tmsId: rec.tmsId });
          }
          return map;
        },
      },
    };
  }

  tmuxOps(): TmuxOps {
    return {
      kill: async (name: string) => { this.killSession(name); },
      rename: async (from: string, to: string) => { this.renameSession(from, to); },
      create: async (name: string, directory?: string) => {
        if (this.sessions.has(name)) throw new Error(`duplicate session: ${name}`);
        this.addSession(name, { path: directory ?? "/tmp" });
      },
    };
  }

  sources(current: string | null): Sources {
    return {
      snapshot: async () => ({
        sessions: [...this.sessions.values()].map(({ runningAgents: _, ...s }) => ({ ...s })),
        current,
        status: "",
      }),
      store: (wanted) => readStore(wanted, this.env),
    };
  }

  async adopt(path: string | readonly string[], sessionName: string): Promise<void> {
    await contextOps.adoptSession(this.sessionRef(sessionName), splitPath(path), [], this.deps());
  }

  async release(sessionName: string): Promise<void> {
    await contextOps.releaseSession(this.sessionRef(sessionName), this.deps());
  }

  async setTitle(path: string | readonly string[], title: string | null): Promise<void> {
    await contextOps.retitleContext(splitPath(path), title || null, this.deps());
  }

  async renameContext(path: string | readonly string[], newKey: string, options?: { replaceArchived?: boolean }) {
    return contextOps.renameContextKey(splitPath(path), newKey, options, this.deps());
  }

  async moveContext(path: string | readonly string[], destination: string | readonly string[] | null, options = { replaceArchived: false }) {
    const dest = destination === null ? null : splitPath(destination);
    await contextOps.moveContextTo(splitPath(path), dest, options, this.deps());
  }

  inStore<T>(use: (db: ReturnType<typeof openStore>) => T): T {
    const db = openStore(this.env);
    try {
      return use(db);
    } finally {
      db.close();
    }
  }

  rememberedScope(): readonly string[] {
    return this.inStore((db) => readRemembered(db).scope);
  }

  rememberScope(scope: readonly string[]): void {
    this.inStore((db) => remember(db, { scope }));
  }

  async list(): Promise<string> {
    const { result, live } = await contextOps.usingStore({ create: false }, (db) => readContexts(db), this.deps());
    if (!result) return "";
    return renderTree(contextTree(result.contexts, result.members, live));
  }

  async history(path: string | readonly string[]): Promise<string> {
    const keys = splitPath(path);
    const { result } = await contextOps.usingStore(
      { create: false },
      (db) => historyEntries(readContexts(db).contexts, readHistory(db), keys),
      this.deps(),
    );
    if (!result) throw new Error(`no context "${formatPath(keys)}"`);
    return renderHistory(result, (d) => d);
  }

  resetStore(): void {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(storePath(this.env) + suffix, { force: true });
  }

  async open(options: OpenUiOptions = {}): Promise<UiHarness> {
    const loaded = parseConfig(JSON.stringify(options.config ?? {}), options.configPath ?? "config.json");
    const { config } = loaded;
    const current = options.session ?? null;
    const sources = this.sources(current);
    const { data: initial, remembered, problem } = await read(config, sources, { remembered: true });
    const warning = [options.warning ?? loaded.warning, problem].filter((t) => t !== null).join(" · ") || null;
    const writes = inOrder((patch: Partial<Remembered>) =>
      withDb({ create: true, env: this.env }, async (db) => remember(db, patch)).then(() => {}),
    );
    const deps = this.deps();
    const pending = new Set<Promise<unknown>>();
    const track = <T>(p: Promise<T>): Promise<T> => {
      pending.add(p);
      p.then(() => { pending.delete(p); }, () => { pending.delete(p); });
      return p;
    };

    let exited: Result | undefined;
    const props: Props = {
      config,
      warning,
      initial,
      remembered: options.remembered ?? remembered,
      reload: () => track(read(config, sources, { remembered: false }).then((r) => r.data)),
      remember: (patch) => track(writes.write(patch)),
      move: (session, destination) =>
        track(
          destination.length
            ? contextOps.adoptSession(session, destination, config.agent.ignoreWhenPaneRuns, deps)
            : contextOps.releaseSession(session, deps),
        ),
      moveContext: (path, destination, opts) =>
        track(
          (async () => {
            try {
              await contextOps.moveContextTo(path, destination.length ? destination : null, opts, deps);
            } catch (e) {
              if (!(e instanceof contextOps.MoveRefused) || e.refused !== "taken-archived") throw e;
              throw new Error(`"${formatPath([...destination, path[path.length - 1]!])}" already exists`);
            }
          })(),
        ),
      createContext: (sessions, path, title, opts) =>
        track(contextOps.createContextFor(sessions, path, title, config.agent.ignoreWhenPaneRuns, opts, deps)),
      edit: {
        title: (path, title) => track(contextOps.retitleContext(path, title, deps)),
        rename: (path, contextKey, opts) => track(contextOps.renameContextKey(path, contextKey, opts, deps)),
      },
      onExit: (result) => {
        exited = result;
        if (result?.type === "switch" && result.resetScope) {
          void track(writes.write({ scope: [] }).catch(() => {}));
        }
      },
    };

    const baseOps = this.tmuxOps();
    const trackedOps: TmuxOps = {
      kill: (name) => track(baseOps.kill(name)),
      rename: (from, to) => track(baseOps.rename(from, to)),
      create: (name, dir) => track(baseOps.create(name, dir)),
    };

    return createUiHarness({
      props,
      tmuxOps: trackedOps,
      width: options.width,
      pending,
      settledExtra: () => writes.settled(),
      getExited: () => exited,
    });
  }

  dispose(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export interface OpenUiOptions {
  session?: string | null;
  config?: unknown;
  configPath?: string;
  warning?: string | null;
  remembered?: Remembered;
  width?: number;
}

export interface MemoryUiOptions {
  data: Data;
  config?: unknown;
  warning?: string | null;
  remembered?: Remembered;
  width?: number;
  reload?: () => Promise<Data>;
  remember?: (patch: Partial<Remembered>) => Promise<void>;
  move?: Props["move"];
  moveContext?: Props["moveContext"];
  createContext?: Props["createContext"];
  edit?: Partial<Props["edit"]>;
  tmuxOps?: Partial<TmuxOps>;
}

export interface UiHarness {
  press(...keys: string[]): void;
  paste(text: string): void;
  settle(): Promise<void>;
  ui(): Ui;
  derived(): Derived;
  shown(width?: number): string[];
  labels(width?: number): string[];
  marked(): string[];
  selectedNames(): string[];
  cursorLabel(width?: number): string;
  goTo(target: string | ((label: string) => boolean)): void;
  unfoldAll(): void;
  title(width?: number): string;
  footer(): string;
  meetingLine(): string;
  exitedWith(): Result | undefined;
  isClosed(): boolean;
}

const statusWidth = (states: Config["agent"]["states"], headings: boolean) =>
  Math.max(...Object.values(states).map((s) => 1 + [...s.icon].length + (s.showAge ? 4 : 0) + Math.max(s.showTasks ? 6 : 0, headings ? 3 : 0)));

function formatTreeRow(
  row: Derived["rows"][number],
  config: Config,
  paneWidth: number,
  expanded: ReadonlySet<string>,
  current: string | null,
  selected: boolean,
  marked: boolean,
): string {
  const { node, depth } = row;
  const cursor = selected ? "▌" : " ";
  const indent = "  ".repeat(depth);
  if (node.kind === "group") {
    const open = expanded.has(node.id);
    const columns = paneWidth - 1 - indent.length - 2 - statusWidth(config.agent.states, true);
    const heading = fitHeading({ title: node.title, contextKey: node.name, count: open ? null : node.count }, columns);
    const keyPart = heading.contextKey === null ? "" : `${MARK}${heading.contextKey}`;
    const countPart = heading.count === null ? "" : ` (${heading.count})`;
    return `${cursor}${indent}${open ? "▾ " : "▸ "}${heading.text}${keyPart}${countPart}`;
  }
  const isCurrent = node.session.name === current;
  const mark = marked ? MARK_PREFIX : "  ";
  return `${cursor}${indent}${mark}${node.session.name}${isCurrent ? " (current)" : ""}`;
}

function formatDestinationRow(
  row: Derived["destinations"][number],
  config: Config,
  paneWidth: number,
  headingIds: ReadonlySet<string>,
  selected: boolean,
): string {
  if (row.group) {
    return formatTreeRow({ node: row.group, depth: row.depth, parent: null }, config, paneWidth, headingIds, null, selected, false);
  }
  return `${selected ? "▌" : " "}  ${row.label}`;
}

function createUiHarness(opts: {
  props: Props;
  tmuxOps?: Partial<TmuxOps>;
  width?: number;
  pending: Set<Promise<unknown>>;
  settledExtra?: () => Promise<void>;
  getExited: () => Result | undefined;
}): UiHarness {
  const { props, tmuxOps, pending, settledExtra, getExited } = opts;
  const defaultWidth = opts.width ?? 200;
  const { config } = props;
  const uiRef = { current: initialUi(props.initial, config, props.warning, props.remembered) };
  const previewRef = { current: null as ScrollBoxRenderable | null };
  const helpRef = { current: null as ScrollBoxRenderable | null };
  const update = (patch: Partial<Ui>) => { uiRef.current = { ...uiRef.current, ...patch }; };
  const actions = createActions({ props, uiRef, previewRef, helpRef, update, tmuxOps });

  const paneWidthOf = (width = defaultWidth) => {
    const leftWidth = Math.max(Math.min(Math.floor(width * 0.4), 60), 24);
    return (uiRef.current.preview ? leftWidth : width) - 2;
  };

  const getDerived = () => derive(uiRef.current, config);

  const getShown = (width = defaultWidth): string[] => {
    const s = uiRef.current;
    const d = getDerived();
    const pw = paneWidthOf(width);
    if (s.mode.kind === "destination") {
      if (d.destinations.length === 0) return ["  no match"];
      const headingIds = new Set(d.destinations.map((r) => r.id));
      const cursor = destinationIndex(d, s.mode, s.data);
      return d.destinations.map((r, i) => formatDestinationRow(r, config, pw, headingIds, i === cursor));
    }
    if (s.view === "sessions") {
      if (d.matches.length === 0) return [];
      return d.matches.map((m, i) => `${i === d.sessionsIndex ? "▌" : " "}${m.session.name}`);
    }
    const markedIds = new Set(d.selected.map((x) => x.id));
    const out: string[] = [];
    if (d.outside) out.push(` no match in ${d.scope[d.scope.length - 1]} · all contexts shown`);
    for (let i = 0; i < d.rows.length; i++) {
      const r = d.rows[i]!;
      const isMarked = r.node.kind === "session" && markedIds.has(r.node.session.id);
      out.push(formatTreeRow(r, config, pw, d.expanded, s.data.current, i === d.treeIndex, isMarked));
    }
    return out;
  };

  const unmarked = (label: string) => (label.startsWith(MARK_PREFIX) ? label.slice(MARK_PREFIX.length) : label);

  const getLabels = (width = defaultWidth): string[] => getShown(width).map((r) => r.slice(1).trim());

  const getCursorLabel = (width = defaultWidth): string => {
    const row = getShown(width).find((r) => r.startsWith("▌"));
    return row ? unmarked(row.slice(1).trim()) : "";
  };

  const press = (...keys: string[]) => {
    for (const k of normalizeKeys(keys)) actions.handleKey(k);
  };

  const goTo = (target: string | ((label: string) => boolean)) => {
    const match = typeof target === "string" ? (label: string) => unmarked(label) === target || label === target : target;
    const list = getShown();
    const cur = list.findIndex((r) => r.startsWith("▌"));
    const idx = list.findIndex((r) => match(r.slice(1).trim()));
    if (idx < 0) throw new Error(`target row not visible:\n${list.join("\n")}`);
    if (cur < 0) throw new Error(`no cursor row visible:\n${list.join("\n")}`);
    const delta = idx - cur;
    if (delta !== 0) press(...Array<string>(Math.abs(delta)).fill(delta > 0 ? "down" : "up"));
  };

  const unfoldAll = () => {
    const clean = (label: string) => unmarked(label).replace(/^[▾▸] /, "").replace(/ \(\d+\)$/, "");
    const start = clean(getCursorLabel());
    for (;;) {
      const list = getLabels();
      const folded = list.findIndex((label) => label.startsWith("▸ "));
      if (folded < 0) break;
      goTo((label) => label === list[folded]);
      press("l");
    }
    if (start) goTo((label) => clean(label) === start);
  };

  const getTitle = (width = defaultWidth): string => {
    const s = uiRef.current;
    const d = getDerived();
    const pw = paneWidthOf(width);
    const dest = s.mode.kind === "destination" ? s.mode : null;
    const others = s.data.sessions.length - (s.data.current && config.sessions.excludeCurrentSession ? 1 : 0);
    const raw = dest
      ? destinationTitle(dest.subject.shown, dest.subject.kind === "sessions" ? dest.subject.sessions.length : 1, pw - TITLE_MARGIN)
      : s.view === "sessions"
        ? ` all sessions · ${SORT_LABELS[s.sortKey]}${s.query ? ` · ${d.matches.length}/${others}` : ""} `
        : scopeTitle(d.scope, s.data.titles, d.selected.length, needyOutside(s.data.sessions, d.needy, d.scope), pw - TITLE_MARGIN);
    return raw.trim();
  };

  const getFooter = (): string => {
    const s = uiRef.current;
    const d = getDerived();
    return footerText(config, {
      mode: s.mode,
      view: s.view,
      next: actions.nextView(s.view),
      query: s.query,
      preview: s.preview,
      message: s.message,
      line: d.keyLine,
    });
  };

  const getMeetingLine = (): string => {
    const s = uiRef.current;
    if (s.mode.kind !== "destination" || s.mode.subject.kind !== "context") return "";
    const d = getDerived();
    const idx = destinationIndex(d, s.mode, s.data);
    return meetingLine(d.destinations[idx], s.mode.subject.path);
  };

  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      const batch = [...pending];
      if (batch.length === 0) break;
      await Promise.allSettled(batch);
    }
    if (settledExtra) await settledExtra();
    await Promise.resolve();
  };

  return {
    press,
    paste: (text: string) => actions.handlePaste(text.replace(/[\r\n]+/g, " ")),
    settle,
    ui: () => uiRef.current,
    derived: getDerived,
    shown: getShown,
    labels: getLabels,
    marked: () => getLabels().filter((l) => l.startsWith(MARK_PREFIX)).map(unmarked),
    selectedNames: () => getDerived().selected.map((s) => s.name),
    cursorLabel: getCursorLabel,
    goTo,
    unfoldAll,
    title: getTitle,
    footer: getFooter,
    meetingLine: getMeetingLine,
    exitedWith: getExited,
    isClosed: () => getExited() !== undefined,
  };
}

/** Pure in-memory harness (no SQLite, no filesystem) for fast unit-level UI state tests. */
export function createMemoryUi(options: MemoryUiOptions): UiHarness {
  const loaded = parseConfig(JSON.stringify(options.config ?? {}), "config.json");
  const { config } = loaded;
  const pending = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    p.then(() => { pending.delete(p); }, () => { pending.delete(p); });
    return p;
  };
  let exited: Result | undefined;
  const props: Props = {
    config,
    warning: options.warning ?? loaded.warning,
    initial: options.data,
    remembered: options.remembered ?? NOTHING_REMEMBERED,
    reload: () => track((options.reload ?? (async () => options.data))()),
    remember: (patch) => track((options.remember ?? (async () => {}))(patch)),
    move: (s, d) => track((options.move ?? (async () => {}))(s, d)),
    moveContext: (p, d, o) => track((options.moveContext ?? (async () => {}))(p, d, o)),
    createContext: (s, p, t, o) => track((options.createContext ?? (async () => null))(s, p, t, o)),
    edit: {
      title: (p, t) => track((options.edit?.title ?? (async () => {}))(p, t)),
      rename: (p, k, o) => track((options.edit?.rename ?? (async () => null))(p, k, o)),
    },
    onExit: (result) => { exited = result; },
  };
  const ops = options.tmuxOps
    ? {
        ...(options.tmuxOps.kill && { kill: (n: string) => track(options.tmuxOps!.kill!(n)) }),
        ...(options.tmuxOps.rename && { rename: (a: string, b: string) => track(options.tmuxOps!.rename!(a, b)) }),
        ...(options.tmuxOps.create && { create: (n: string, d?: string) => track(options.tmuxOps!.create!(n, d)) }),
      }
    : undefined;
  return createUiHarness({ props, tmuxOps: ops, width: options.width, pending, getExited: () => exited });
}

export function formatError(e: unknown): string {
  return errorMessage(e);
}
