/** The store's queries about context history: the agent sessions behind each context. */
import type { Database } from "bun:sqlite";
import type { HistoryRow } from "../contexts";

/** An agent session as it was seen in a session, at a start or an end. */
export interface AgentSessionSeen {
  /** The agent tool's own id for the agent session (ADR #74). */
  agentId: string;
  /** The `@tms_id` of the session it runs in. */
  tmsId: string;
  /** That session's name now. */
  sessionName: string;
  directory: string;
  configDir: string;
}

/**
 * Records that the agent session was active now in the context its session is a member of: the
 * agent session's row is written as seen, its context history row there gets `now` as last active
 * (and as first recorded, when new), and the context is recorded at `now`. A start and an end are
 * the same write. False, writing nothing, when the session is a member of none. All of it or
 * nothing, in one transaction.
 */
export function recordActive(db: Database, seen: AgentSessionSeen, now: number): boolean {
  const member = db.query<{ contextId: number }, [string]>("SELECT context_id AS contextId FROM members WHERE tms_id = ?");
  const upsertAgent = db.query<null, [string, string, string, string, string]>(
    `INSERT INTO agent_sessions (agent_id, tms_id, session_name, directory, config_dir) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (agent_id) DO UPDATE SET
       tms_id = excluded.tms_id, session_name = excluded.session_name,
       directory = excluded.directory, config_dir = excluded.config_dir`,
  );
  const upsertHistory = db.query<null, [number, string, number, number]>(
    `INSERT INTO context_history (context_id, agent_id, recorded_at, last_active) VALUES (?, ?, ?, ?)
     ON CONFLICT (context_id, agent_id) DO UPDATE SET last_active = excluded.last_active`,
  );
  const touch = db.query<null, [number, number]>("UPDATE contexts SET recorded_at = ? WHERE id = ?");

  // IMMEDIATE, so that the membership read is still true when the rows are written.
  return db
    .transaction((): boolean => {
      const contextId = member.get(seen.tmsId)?.contextId;
      if (contextId === undefined) return false;
      upsertAgent.run(seen.agentId, seen.tmsId, seen.sessionName, seen.directory, seen.configDir);
      upsertHistory.run(contextId, seen.agentId, now, now);
      touch.run(now, contextId);
      return true;
    })
    .immediate();
}

/** An agent session running in a session at the moment it is adopted: what `AgentSessionSeen` holds but the session's id. */
export type AgentSessionRunning = Omit<AgentSessionSeen, "tmsId">;

/**
 * The context history an adoption writes, for the session with id `tmsId` that moves from the
 * context `left` (null for none) to `joined`, at `now`, with these agent sessions running in it:
 *
 * 1. each running one is written as seen now, under the session's current name;
 * 2. when the session leaves another context, each running one was active there until now;
 * 3. every agent session recorded for the session gets a row in `joined` if it has none, first
 *    recorded now and never active: a session brings its past with it;
 * 4. each running one is active in `joined` now.
 *
 * Nothing is removed from `left`: the old context keeps its mark. Run it inside the adoption's
 * transaction, after the membership is read.
 */
export function recordAdoption(
  db: Database,
  { tmsId, left, joined, running, now }: { tmsId: string; left: number | null; joined: number; running: readonly AgentSessionRunning[]; now: number },
): void {
  const upsertAgent = db.query<null, [string, string, string, string, string]>(
    `INSERT INTO agent_sessions (agent_id, tms_id, session_name, directory, config_dir) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (agent_id) DO UPDATE SET
       tms_id = excluded.tms_id, session_name = excluded.session_name,
       directory = excluded.directory, config_dir = excluded.config_dir`,
  );
  const active = db.query<null, [number, string, number, number]>(
    `INSERT INTO context_history (context_id, agent_id, recorded_at, last_active) VALUES (?, ?, ?, ?)
     ON CONFLICT (context_id, agent_id) DO UPDATE SET last_active = excluded.last_active`,
  );
  const bringPast = db.query<null, [number, number, string]>(
    `INSERT INTO context_history (context_id, agent_id, recorded_at, last_active)
     SELECT ?, agent_id, ?, NULL FROM agent_sessions WHERE tms_id = ?
     ON CONFLICT (context_id, agent_id) DO NOTHING`,
  );

  for (const agent of running) {
    upsertAgent.run(agent.agentId, tmsId, agent.sessionName, agent.directory, agent.configDir);
  }
  if (left !== null && left !== joined) for (const agent of running) active.run(left, agent.agentId, now, now);
  bringPast.run(joined, now, tmsId);
  for (const agent of running) active.run(joined, agent.agentId, now, now);
}

/** Every context history row, with the agent session it names. */
export function readHistory(db: Database): HistoryRow[] {
  return db
    .query<HistoryRow, []>(
      `SELECT h.context_id AS contextId, h.agent_id AS agentId, a.session_name AS sessionName,
              a.directory, a.config_dir AS configDir, h.recorded_at AS recordedAt, h.last_active AS lastActive
       FROM context_history h JOIN agent_sessions a ON a.agent_id = h.agent_id
       ORDER BY h.context_id, h.agent_id`,
    )
    .all();
}
