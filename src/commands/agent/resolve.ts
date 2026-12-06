import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expandHome, stateDir, type Config, type ReportedState, type Resolver } from "../../config";

export const REPORTED_STATES: readonly ReportedState[] = ["waiting", "done", "running", "idle", "clear"];

export const isReportedState = (s: string): s is ReportedState => (REPORTED_STATES as readonly string[]).includes(s);

export interface ResolveInput {
  /** The state the hook reported. */
  reported: ReportedState;
  /** The pane's state before this call, "" if none. */
  previous: string;
  /** "" when there is no pane (a --check outside tmux). */
  pane: string;
  source: string | undefined;
  /** The hook's payload, passed to each resolver on stdin. */
  payload: Uint8Array;
}

export interface Attempt {
  index: number;
  resolver: Resolver;
  outcome: "decided" | "deferred" | "skipped" | "failed";
  state?: ReportedState;
  /** Why it was skipped or failed. */
  detail?: string;
}

export interface Resolution {
  state: ReportedState;
  attempts: Attempt[];
}

/** The resolvers configured for a reported state that apply to a source, in order. */
export function resolversFor(config: Config, reported: ReportedState, source: string | undefined): Resolver[] {
  return (config.agent.resolvers[reported] ?? []).filter((r) => r.source === undefined || r.source === source);
}

/**
 * Runs the reported state's resolvers in order. The first that prints a state decides; empty
 * output, a non-zero exit, a timeout or output that isn't a state moves on to the next. If none
 * decides, the reported state stands. Only the reported state's list runs, once.
 */
export async function resolve(config: Config, input: ResolveInput): Promise<Resolution> {
  const attempts: Attempt[] = [];
  const list = config.agent.resolvers[input.reported] ?? [];
  for (const [index, resolver] of list.entries()) {
    if (resolver.source !== undefined && resolver.source !== input.source) {
      attempts.push({ index, resolver, outcome: "skipped", detail: `source is not "${resolver.source}"` });
      continue;
    }
    const attempt = await run(resolver, input, resolver.timeoutMs ?? config.agent.resolverTimeoutMs);
    attempts.push({ index, resolver, ...attempt });
    if (attempt.outcome === "decided") return { state: attempt.state!, attempts };
  }
  return { state: input.reported, attempts };
}

async function run(
  resolver: Resolver,
  input: ResolveInput,
  timeoutMs: number,
): Promise<Pick<Attempt, "outcome" | "state" | "detail">> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(["sh", "-c", expandHome(resolver.command)], {
      stdin: input.payload,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        TMS_STATE: input.reported,
        TMS_PREVIOUS_STATE: input.previous,
        TMS_PANE: input.pane,
        TMS_SOURCE: input.source ?? "",
      },
    });
  } catch (e) {
    return { outcome: "failed", detail: `can't start: ${e instanceof Error ? e.message : e}` };
  }

  const finished = Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  // A command can leave children holding the pipes open, so on timeout tms stops waiting rather
  // than waiting for the pipes to close.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((done) => (timer = setTimeout(() => done("timeout"), timeoutMs)));
  const result = await Promise.race([finished, timedOut]);
  clearTimeout(timer);
  if (result === "timeout") {
    proc.kill("SIGKILL");
    return { outcome: "failed", detail: `timed out after ${timeoutMs}ms` };
  }

  const [stdout, stderr, code] = result;
  const output = stdout.trim();
  if (code !== 0) {
    const said = stderr.trim().split("\n").at(-1);
    return { outcome: "failed", detail: `exited with ${code}${said ? `: ${said}` : ""}` };
  }
  if (output === "") return { outcome: "deferred" };
  if (!isReportedState(output)) {
    return { outcome: "failed", detail: `printed "${output.slice(0, 60)}", not one of ${REPORTED_STATES.join(", ")}` };
  }
  return { outcome: "decided", state: output };
}

/** Reads a hook's payload from stdin: nothing from a terminal, and no more than `timeoutMs` of waiting. */
export async function readPayload(timeoutMs = 1000): Promise<Uint8Array> {
  if (process.stdin.isTTY) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  const reader = Bun.stdin.stream().getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timeout">((done) => (timer = setTimeout(() => done("timeout"), timeoutMs)));
  while (true) {
    const next = await Promise.race([reader.read(), deadline]);
    if (next === "timeout" || next.done) break;
    chunks.push(next.value);
  }
  clearTimeout(timer);
  reader.releaseLock();
  return Buffer.concat(chunks);
}

export const logPath = (env: NodeJS.ProcessEnv = process.env) => join(stateDir(env), "resolvers.log");

/** Appends a line to the resolver log. Logging never fails the hook. */
export function log(line: string, env: NodeJS.ProcessEnv = process.env): void {
  try {
    mkdirSync(stateDir(env), { recursive: true });
    appendFileSync(logPath(env), `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

/** One log line per resolver that failed: hooks have nowhere else to show it. */
export function logFailures(input: ResolveInput, attempts: Attempt[], env: NodeJS.ProcessEnv = process.env): void {
  for (const a of attempts) {
    if (a.outcome !== "failed") continue;
    const where = `pane=${input.pane || "-"} source=${input.source ?? "-"} reported=${input.reported}`;
    log(`${where} resolver #${a.index + 1} (${a.resolver.command}): ${a.detail}`, env);
  }
}
