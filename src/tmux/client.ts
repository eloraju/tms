import { HOME } from "../config";
import { mostUrgent, OPTION_NAMES, panesBySession, runningAgentSessions, type Agent, type PaneAgent, type RunningAgentSession } from "../domain/agent";
import type { Metadata } from "../meta";
import { indexByTmsId, newTmsId, sharedIdMessage, TMS_ID_OPTION, type SessionRow } from "../session-id";
import { sessionOptionsOf, STATUS_OPTION } from "./options";

export interface Session {
  id: string; name: string; lastAttached: number; activity: number; path: string;
  attached: boolean; agent: Agent | null; agents: PaneAgent[]; meta: Metadata; tmsId: string;
}
export interface Snapshot { sessions: Session[]; current: string | null; status: string }
export interface SessionRef { id: string; name: string }
export interface PreviewWindow { active: boolean; label: string; path: string }
export interface Preview { windows: PreviewWindow[]; content: string }

export async function tmux(...args: string[]): Promise<string> {
  const proc = Bun.spawn(["tmux", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`tmux ${args[0]}: ${err.trim() || `exit ${code}`}`);
  return out;
}

export const lines = (out: string): string[][] => out.split("\n").filter((l) => l !== "").map((l) => l.split("\t"));
export const target = (name: string) => `=${name}`;
export const escapeTmuxValue = (value: string) => value.replace(/;$/, "\\;");
export const sanitizeName = (name: string): string => name.trim().replace(/[.:]/g, "_");
export const tildify = (path: string): string => (path === HOME || path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path);

const PANE_COLUMNS = ["#{pane_id}", ...(["mod", "session", "configDir", "why"] as const).map((f) => `#{${OPTION_NAMES[f]}}`)].join("\t");
const LIST_PANES = ["list-panes", "-a", "-F", `#{session_name}\t#{${OPTION_NAMES.state}}\t#{${OPTION_NAMES.since}}\t#{pane_current_command}\t#{${OPTION_NAMES.tasks}}\t#{${OPTION_NAMES.seen}}\t${PANE_COLUMNS}`];

export const agentPanes = async (shells: readonly string[]): Promise<{ name: string; agents: PaneAgent[] }[]> =>
  [...panesBySession(lines(await tmux(...LIST_PANES)), shells)].map(([name, agents]) => ({ name, agents }));

export async function runningAgentSessionsIn(sessionId: string, shells: readonly string[]): Promise<RunningAgentSession[]> {
  const format = ["#{pane_current_command}", ...(["session", "configDir", "cwd"] as const).map((f) => `#{${OPTION_NAMES[f]}}`), "#{pane_current_path}"];
  return runningAgentSessions(lines(await tmux("list-panes", "-s", "-t", `${sessionId}:`, "-F", format.join("\t"))), shells);
}

export async function clientHere(): Promise<{ client: string; pane: string } | null> {
  if (!process.env.TMUX) return null;
  const [client = "", pane = ""] = (await tmux("display-message", "-p", "#{client_name}\t#{pane_id}").catch(() => "")).trim().split("\t");
  return client && pane ? { client, pane } : null;
}

export const showMessage = async (client: string, text: string): Promise<void> =>
  void (await tmux("display-message", "-c", client, text.replaceAll("#", "##")));

export const seenArgs = (name: string, pane?: string): string[] =>
  ["set-option", "-p", "-t", pane ?? `${target(name)}:`, OPTION_NAMES.seen, "1"];

export const switchArgs = (name: string, pane?: string, client?: string): string[] =>
  ["switch-client", ...(client ? ["-c", client] : []), "-t", pane ?? target(name), ";", ...seenArgs(name, pane)];

export const switchClientTo = async (client: string, name: string, pane: string): Promise<void> =>
  void (await tmux(...switchArgs(name, pane, client)));

export async function snapshot(shells: readonly string[]): Promise<Snapshot> {
  const [sessionsOut, panesOut, current] = await Promise.all([
    tmux("list-sessions", "-F", `#{session_id}\t#{session_name}\t#{session_last_attached}\t#{session_activity}\t#{pane_current_path}\t#{session_attached}\t#{${STATUS_OPTION}}`).then(lines),
    tmux(...LIST_PANES),
    process.env.TMUX ? tmux("display-message", "-p", "#S").then((s) => s.trim(), () => null) : Promise.resolve(null),
  ]);
  const panes = panesBySession(lines(panesOut), shells);
  const options = await sessionOptionsOf(sessionsOut.map(([id = ""]) => id));
  const sessions = sessionsOut.map(([id = "", name = "", lastAttached, activity, path = "", attached = ""], i): Session => ({
    id, name, lastAttached: Number(lastAttached) || 0, activity: Number(activity) || 0, path, attached: attached !== "0",
    agent: mostUrgent(panes.get(name) ?? []), agents: panes.get(name) ?? [], meta: options[i]?.meta ?? {}, tmsId: options[i]?.tmsId ?? "",
  }));
  const [first] = sessionsOut;
  return { sessions, current: current || null, status: first ? first.slice(6).join("\t") : "" };
}

export async function switchTo(name: string, pane?: string, seen?: () => Promise<unknown>): Promise<void> {
  if (process.env.TMUX) {
    const landed = pane ? await tmux(...switchArgs(name, pane)).then(() => true, () => false) : false;
    if (!landed) await tmux(...switchArgs(name));
    await seen?.();
  } else {
    const landing = pane && (await tmux(...seenArgs(name, pane)).then(() => pane, () => undefined));
    if (!landing) await tmux(...seenArgs(name)).catch(() => {});
    await seen?.();
    await Bun.spawn(["tmux", "attach-session", "-t", landing || target(name)], { stdio: ["inherit", "inherit", "inherit"] }).exited;
  }
}

export const create = async (name: string, cwd = HOME): Promise<void> =>
  void (await tmux("new-session", "-d", "-s", name, "-c", cwd, ";", "set-option", "-t", `${target(name)}:`, TMS_ID_OPTION, newTmsId()));

export async function ensureTmsId(name: string): Promise<string> {
  const session = `${target(name)}:`;
  const id = (await tmux("set-option", "-o", "-q", "-t", session, TMS_ID_OPTION, newTmsId(), ";", "show-options", "-v", "-t", session, TMS_ID_OPTION)).trim();
  if (!id) throw new Error(`tmux: no ${TMS_ID_OPTION} on session "${name}"`);
  const carriers = indexByTmsId(await sessionRows()).shared.get(id);
  if (carriers) throw new Error(sharedIdMessage(new Map([[id, carriers]])));
  return id;
}

export async function tmsIdOf(session: SessionRef): Promise<string | null> {
  try {
    return (await tmux("show-options", "-v", "-t", `${session.id}:`, TMS_ID_OPTION)).trim();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (/invalid option/.test(error.message)) return "";
    if (/no such session|can't find session/.test(error.message)) return null;
    throw error;
  }
}

export async function liveSessionsByTmsId(): Promise<Map<string, SessionRow>> {
  const { sessions, shared } = indexByTmsId(await sessionRows());
  if (shared.size > 0) throw new Error(sharedIdMessage(shared));
  return sessions;
}

async function sessionRows(): Promise<SessionRow[]> {
  const listed = lines(await tmux("list-sessions", "-F", "#{session_id}\t#{session_name}"));
  if (listed.length === 0) return [];
  const options = await sessionOptionsOf(listed.map(([id = ""]) => id));
  return listed.map(([id = "", name = ""], i) => ({ id, name, tmsId: options[i]?.tmsId ?? "" }));
}

export const kill = async (name: string): Promise<void> => void (await tmux("kill-session", "-t", target(name)));
export const rename = async (from: string, to: string): Promise<void> => void (await tmux("rename-session", "-t", target(from), to));

export async function preview(name: string, historyLines: number): Promise<Preview> {
  const [windowsOut, content] = await Promise.all([
    tmux("list-windows", "-t", target(name), "-F", "#{window_active}\t#{window_index}:#{window_name}\t#{pane_current_path}"),
    tmux("capture-pane", "-ep", "-S", `-${historyLines}`, "-t", `${target(name)}:`),
  ]);
  const windows = lines(windowsOut).map(([active, label = "", path = ""]) => ({ active: active === "1", label, path: tildify(path) }));
  return { windows, content: content.replace(/\s+$/, "") };
}

export async function currentSession(env: NodeJS.ProcessEnv = process.env): Promise<SessionRef | null> {
  if (!env.TMUX) return null;
  const flag = env.TMUX_PANE ? ["-t", env.TMUX_PANE] : [];
  const [id, name] = (await tmux("display-message", "-p", ...flag, "#{session_id}\t#{session_name}").catch(() => "")).trim().split("\t");
  return id && name ? { id, name } : null;
}

export async function sessionByName(name: string): Promise<SessionRef | null> {
  const row = lines(await tmux("list-sessions", "-F", "#{session_id}\t#{session_name}")).find(([, n]) => n === name);
  return row ? { id: row[0]!, name } : null;
}
