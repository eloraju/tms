import { NO_OPTIONS, OPTION_FIELDS, OPTION_NAMES, type AgentChange, type PaneOptions } from "../domain/agent";
import { type Metadata, optionName, parseShowOptions, showOptionsBlocks } from "../meta";
import { parseOwnIdOption, parseSessionOptions, type SessionOptions } from "../session-id";
import { escapeTmuxValue, tmux } from "./client";

export const STATUS_OPTION = "@tms_status";
export const writeStatus = async (value: string): Promise<void> => void (await tmux("set-option", "-g", STATUS_OPTION, escapeTmuxValue(value)));
export const removeStatus = async (): Promise<void> => void (await tmux("set-option", "-gu", "-q", STATUS_OPTION));

export interface AgentPane { options: PaneOptions; isOnScreen: boolean }
export const NO_PANE: AgentPane = { options: NO_OPTIONS, isOnScreen: false };

const PANE_FORMAT = ["#{&&:#{pane_active},#{&&:#{window_active},#{session_attached}}}", ...OPTION_FIELDS.map((f) => `#{${OPTION_NAMES[f]}}`)].join("\t");

export function parseAgentPane(out: string): AgentPane {
  const [onScreen, ...values] = out.replace(/\n$/, "").split("\t");
  const options = Object.fromEntries(OPTION_FIELDS.map((f, i) => [f, values[i]?.trim() ?? ""])) as unknown as PaneOptions;
  return { options, isOnScreen: onScreen === "1" };
}

export const agentPaneOf = async (pane: string): Promise<AgentPane> =>
  parseAgentPane(await tmux("display-message", "-p", "-t", pane, PANE_FORMAT));

export async function explainPaneOf(pane: string): Promise<{ pane: string; where: string; command: string; options: PaneOptions } | null> {
  const format = `#{pane_id}\t#{session_name}:#{window_index}.#{pane_index}\t#{pane_current_command}\t${PANE_FORMAT}`;
  const [id = "", where = "", command = "", ...rest] = (await tmux("display-message", "-p", "-t", pane, format)).replace(/\n$/, "").split("\t");
  return id === "" ? null : { pane: id, where, command, options: parseAgentPane(rest.join("\t")).options };
}

export type SeenHooks = "plain" | "summary" | null;
export const seenHooksIn = (out: string): SeenHooks =>
  !out.includes(OPTION_NAMES.seen) ? null : out.includes("tms agent summary") ? "summary" : "plain";

export const seenHooks = async (): Promise<SeenHooks> =>
  seenHooksIn((await Promise.all([tmux("show-hooks", "-g"), tmux("show-hooks", "-gw").catch(() => "")])).join("\n"));

export function changeArgs(pane: string, change: AgentChange): string[] {
  const commands = [
    ...change.unset.map((name) => ["set-option", "-p", "-u", "-q", "-t", pane, name]),
    ...Object.entries(change.set).map(([name, value]) => ["set-option", "-p", "-t", pane, name, escapeTmuxValue(value)]),
  ];
  return commands.flatMap((cmd, i) => (i > 0 ? [";", ...cmd] : cmd));
}

export async function applyAgentChange(pane: string, change: AgentChange): Promise<void> {
  const args = changeArgs(pane, change);
  if (args.length > 0) await tmux(...args);
}

export const paneExists = (pane: string): Promise<boolean> =>
  tmux("display-message", "-p", "-t", pane, "#{pane_id}").then((id) => id.trim() !== "", () => false);

const getPaneOption = async (pane: string, option: string): Promise<string> =>
  (await tmux("show-options", "-p", "-q", "-v", "-t", pane, option)).trim();

export const agentStateOf = (pane: string): Promise<string> => getPaneOption(pane, OPTION_NAMES.state);
export const taskLogOf = (pane: string): Promise<string> => getPaneOption(pane, OPTION_NAMES.tasks);
export const appendTaskEvent = async (pane: string, event: string): Promise<void> =>
  void (await tmux("set-option", "-p", "-a", "-t", pane, OPTION_NAMES.tasks, ` ${event}`));

export async function setTaskLog(pane: string, log: string): Promise<void> {
  if (log === "") await tmux("set-option", "-p", "-u", "-t", pane, OPTION_NAMES.tasks);
  else await tmux("set-option", "-p", "-t", pane, OPTION_NAMES.tasks, log);
}

export async function paneSessionOf(pane: string): Promise<{ name: string; tmsId: string }> {
  const out = await tmux("display-message", "-p", "-t", pane, "#{session_name}", ";", "show-options", "-t", pane);
  const nl = out.indexOf("\n");
  return { name: out.slice(0, nl), tmsId: parseOwnIdOption(out.slice(nl + 1)) };
}

export async function sessionOptionsOf(ids: readonly string[]): Promise<SessionOptions[]> {
  if (ids.length === 0) return [];
  const chain = ids.flatMap((id, i) => [...(i > 0 ? [";"] : []), "show-options", "-t", id, ";", "display-message", "-p", ""]);
  try {
    return showOptionsBlocks(await tmux(...chain), ids.length).map(parseSessionOptions);
  } catch {
    return Promise.all(ids.map((id) => tmux("show-options", "-t", id).then(parseSessionOptions, (): SessionOptions => ({ meta: {}, tmsId: "" }))));
  }
}

export const showMeta = async (session: string): Promise<Metadata> => parseShowOptions(await tmux("show-options", "-t", session));
export const setMeta = async (session: string, key: string, value: string): Promise<void> => void (await tmux("set-option", "-t", session, optionName(key), value));
export const unsetMeta = async (session: string, key: string): Promise<void> => void (await tmux("set-option", "-u", "-q", "-t", session, optionName(key)));
