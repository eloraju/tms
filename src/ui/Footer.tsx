import type { Action, Config, ViewName } from "../config";
import * as tmux from "../tmux";
import { formatPath } from "../utils";
import { useConfig, type Mode, type PromptMode } from "./derive";
import { keyLabel } from "./help";
import { placeLabel, type KeyLine } from "./tree";

const VIEW_LABELS: Record<ViewName, string> = { sessions: "sessions", contexts: "contexts" };

function PromptLine({ label, value, hint, hintColor }: { label: string; value: string; hint: string; hintColor: string }) {
  const { theme } = useConfig();
  return (
    <text height={1} wrapMode="none">
      <span fg={theme.accent}>{label}</span>
      {value}
      <span bg={theme.accent}> </span>
      <span fg={hintColor}>{`   ${hint}`}</span>
    </text>
  );
}

function FilterLine({ query, hint }: { query: string; hint: string }) {
  const { theme } = useConfig();
  return (
    <text height={1} wrapMode="none" truncate>
      {query ? (<><span fg={theme.accent}> /</span>{query}<span fg={theme.dim}>{" · esc clears   "}</span></>) : " "}
      <span fg={theme.dim}>{hint}</span>
    </text>
  );
}

function promptProps(mode: PromptMode, line: KeyLine, theme: Config["theme"]) {
  const { spec, error, busy } = mode;
  const meta =
    spec.type === "rename" ? { label: ` rename ${spec.target} → `, busyText: "saving…", hint: "enter save · esc cancel" }
    : spec.type === "newSession" ? { label: ` new session in ${tmux.tildify(spec.directory)} → `, busyText: "creating…", hint: "enter create · esc cancel" }
    : spec.type === "contextKey" ? { label: ` context key of ${formatPath(spec.path)} → `, busyText: "saving…", hint: "enter save · esc cancel", showKey: true }
    : spec.type === "contextTitle" ? { label: ` title of ${formatPath(spec.path)} → `, busyText: "saving…", hint: "enter save · esc cancel" }
    : spec.type === "newContextKey" ? { label: ` ${placeLabel(spec.place)} → `, busyText: "creating…", hint: "enter next · esc cancel", showKey: true }
    : { label: ` title for ${formatPath([...spec.place, spec.contextKey])} → `, busyText: "creating…", hint: "enter create · esc cancel", replace: spec.replaceArchived };

  let hint = meta.hint;
  let hintColor = theme.dim;
  if (error) { hint = error; hintColor = theme.error; }
  else if (busy) hint = meta.busyText;
  else if (meta.showKey && (line.kind === "invalid" || line.kind === "taken")) { hint = line.text; hintColor = theme.error; }
  else if (meta.showKey && line.kind === "replaces") { hint = line.text; hintColor = theme.accent; }
  else if (meta.replace) { hint = "replaces an archived context"; hintColor = theme.accent; }
  return { label: meta.label, value: mode.value, hint, hintColor };
}

function navHint(keys: Config["keys"], view: ViewName, next: ViewName, query: string, preview: boolean): string {
  const k = (action: Action) => keyLabel(keys[action][0]);
  const bound = keys.togglePreview.length > 0;
  const previewHint = preview
    ? `${bound ? `${k("togglePreview")} hide · ` : ""}${k("previewDown")}/${k("previewUp")} scroll · `
    : bound ? `${k("togglePreview")} preview · ` : "";
  const toggle = next === view ? "" : `${k("toggleView")} ${VIEW_LABELS[next]} · `;
  const sort = view === "sessions" && keys.sort.length > 0 ? `${k("sort")} sort · ` : "";
  const selecting = view === "contexts" && keys.toggleSelection.length > 0 ? `${k("toggleSelection")} select · ` : "";
  const moving = view === "contexts" && keys.move.length > 0 ? `${k("move")} move · ` : "";
  const creating = view === "contexts" && keys.newContext.length > 0 ? `${k("newContext")} context · ` : "";
  const fold = view === "sessions" || query ? "" : `${k("collapse")}/${k("expand")} fold · `;
  return `${k("select")} switch · ${k("search")} search · ${fold}${toggle}${sort}${previewHint}${k("rename")} rename · ${selecting}${moving}${creating}${k("newSession")} new · ${k("kill")} kill · ${k("quit")} quit · ${k("help")} help`;
}

export interface FooterProps {
  mode: Mode; view: ViewName; next: ViewName; query: string; preview: boolean; message: string | null; line: KeyLine;
}

export function footerText(config: Config, { mode, view, next, query, preview, message, line }: FooterProps): string {
  const { theme, keys } = config;
  const k = (action: Action) => keyLabel(keys[action][0]);
  const prompt = (label: string, value: string, hint: string) => `${label}${value}    ${hint}`;
  const filter = (q: string, hint: string) => `${q ? ` /${q} · esc clears   ` : " "}${hint}`;
  if (message) return ` ${message}`;
  switch (mode.kind) {
    case "search":
      return prompt(" /", query, `enter ${view === "sessions" ? "switch/create" : "switch"} · ^n/^p move · esc done`);
    case "help":
      return ` ${k("help")}/esc close · ${k("down")}/${k("up")} scroll`;
    case "prompt": {
      const p = promptProps(mode, line, theme);
      return prompt(p.label, p.value, p.hint);
    }
    case "choice":
      return mode.spec.type === "editContext"
        ? ` rename ${mode.spec.path.at(-1)}: (k)ey/(t)itle · esc cancel`
        : ` kill session ${mode.spec.target}? (${k("confirm")}/n)`;
    case "destination":
      if (mode.busy) return " moving…";
      if (mode.searching) return prompt(" /", mode.query, "enter move · ^n/^p up/down · esc done");
      return filter(mode.query, `${k("select")} move · ${k("search")} filter${mode.query ? "" : ` · ${k("back")} cancel`}`);
    case "nav":
      return filter(query, navHint(keys, view, next, query, preview));
  }
}

export function Footer({ mode, view, next, query, preview, message, line }: FooterProps) {
  const { theme, keys } = useConfig();
  const k = (action: Action) => keyLabel(keys[action][0]);
  if (message) return <text height={1} fg={theme.error} wrapMode="none" truncate>{` ${message}`}</text>;

  switch (mode.kind) {
    case "search":
      return <PromptLine label=" /" value={query} hint={`enter ${view === "sessions" ? "switch/create" : "switch"} · ^n/^p move · esc done`} hintColor={theme.dim} />;
    case "help":
      return <text height={1} fg={theme.dim} wrapMode="none" truncate>{` ${k("help")}/esc close · ${k("down")}/${k("up")} scroll`}</text>;
    case "prompt":
      return <PromptLine {...promptProps(mode, line, theme)} />;
    case "choice":
      return mode.spec.type === "editContext" ? (
        <text height={1} wrapMode="none" truncate>
          <span fg={theme.accent}>{` rename ${mode.spec.path.at(-1)}: (k)ey/(t)itle`}</span>
          <span fg={theme.dim}>{" · esc cancel"}</span>
        </text>
      ) : (
        <text height={1} fg={theme.error} wrapMode="none">{` kill session ${mode.spec.target}? (${k("confirm")}/n)`}</text>
      );
    case "destination":
      if (mode.busy) return <text height={1} fg={theme.dim} wrapMode="none" truncate>{" moving…"}</text>;
      if (mode.searching) return <PromptLine label=" /" value={mode.query} hint="enter move · ^n/^p up/down · esc done" hintColor={theme.dim} />;
      return <FilterLine query={mode.query} hint={`${k("select")} move · ${k("search")} filter${mode.query ? "" : ` · ${k("back")} cancel`}`} />;
    case "nav":
      return <FilterLine query={query} hint={navHint(keys, view, next, query, preview)} />;
  }
}
