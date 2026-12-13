import type { Database } from "bun:sqlite";
import type { HistoryRow } from "../contexts";

export interface AgentSessionSeen {
  agentId: string;
  tmsId: string;
  sessionName: string;
  directory: string;
  configDir: string;
}

export type AgentSessionRunning = Omit<AgentSessionSeen, "tmsId">;

const UPSERT_AGENT = `INSERT INTO agent_sessions (agent_id, tms_id, session_name, directory, config_dir) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (agent_id) DO UPDATE SET tms_id = excluded.tms_id, session_name = excluded.session_name, directory = excluded.directory, config_dir = excluded.config_dir`;

const UPSERT_HISTORY = `INSERT INTO context_history (context_id, agent_id, recorded_at, last_active) VALUES (?, ?, ?, ?)
  ON CONFLICT (context_id, agent_id) DO UPDATE SET last_active = excluded.last_active`;

export function recordActive(db: Database, seen: AgentSessionSeen, now: number): boolean {
  const member = db.query<{ contextId: number }, [string]>("SELECT context_id AS contextId FROM members WHERE tms_id = ?");
  const upsertAgent = db.query<null, [string, string, string, string, string]>(UPSERT_AGENT);
  const upsertHistory = db.query<null, [number, string, number, number]>(UPSERT_HISTORY);
  const touch = db.query<null, [number, number]>("UPDATE contexts SET recorded_at = ? WHERE id = ?");
  return db.transaction((): boolean => {
    const contextId = member.get(seen.tmsId)?.contextId;
    if (contextId === undefined) return false;
    upsertAgent.run(seen.agentId, seen.tmsId, seen.sessionName, seen.directory, seen.configDir);
    upsertHistory.run(contextId, seen.agentId, now, now);
    touch.run(now, contextId);
    return true;
  }).immediate();
}

export function recordAdoption(
  db: Database,
  { tmsId, left, joined, running, now }: { tmsId: string; left: number | null; joined: number; running: readonly AgentSessionRunning[]; now: number },
): void {
  const upsertAgent = db.query<null, [string, string, string, string, string]>(UPSERT_AGENT);
  const active = db.query<null, [number, string, number, number]>(UPSERT_HISTORY);
  const bringPast = db.query<null, [number, number, string]>(
    `INSERT INTO context_history (context_id, agent_id, recorded_at, last_active)
     SELECT ?, agent_id, ?, NULL FROM agent_sessions WHERE tms_id = ? ON CONFLICT (context_id, agent_id) DO NOTHING`,
  );
  for (const a of running) upsertAgent.run(a.agentId, tmsId, a.sessionName, a.directory, a.configDir);
  if (left !== null && left !== joined) for (const a of running) active.run(left, a.agentId, now, now);
  bringPast.run(joined, now, tmsId);
  for (const a of running) active.run(joined, a.agentId, now, now);
}

export const readHistory = (db: Database): HistoryRow[] =>
  db.query<HistoryRow, []>(
    `SELECT h.context_id AS contextId, h.agent_id AS agentId, a.session_name AS sessionName,
            a.directory, a.config_dir AS configDir, h.recorded_at AS recordedAt, h.last_active AS lastActive
     FROM context_history h JOIN agent_sessions a ON a.agent_id = h.agent_id ORDER BY h.context_id, h.agent_id`,
  ).all();
