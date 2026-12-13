import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expandHome, stateDir, type Config, type ReportedState, type Resolver } from "../../config";
import { errorMessage, TIMEOUT, withTimeout } from "../../utils";

export const REPORTED_STATES: readonly ReportedState[] = ["waiting", "done", "running", "idle", "clear"];
export const isReportedState = (s: string): s is ReportedState => (REPORTED_STATES as readonly string[]).includes(s);

export interface ResolveInput { reported: ReportedState; previous: string; pane: string; source: string | undefined; payload: Uint8Array }
export interface Attempt { index: number; resolver: Resolver; outcome: "decided" | "deferred" | "skipped" | "failed"; state?: ReportedState; detail?: string }
export interface Resolution { state: ReportedState; attempts: Attempt[] }

export const resolversFor = (config: Config, reported: ReportedState, source: string | undefined): Resolver[] =>
  (config.agent.resolvers[reported] ?? []).filter((r) => r.source === undefined || r.source === source);

export async function resolve(config: Config, input: ResolveInput): Promise<Resolution> {
  const attempts: Attempt[] = [];
  for (const [index, resolver] of (config.agent.resolvers[input.reported] ?? []).entries()) {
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

async function run(resolver: Resolver, input: ResolveInput, timeoutMs: number): Promise<Pick<Attempt, "outcome" | "state" | "detail">> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(["sh", "-c", expandHome(resolver.command)], {
      stdin: input.payload, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, TMS_STATE: input.reported, TMS_PREVIOUS_STATE: input.previous, TMS_PANE: input.pane, TMS_SOURCE: input.source ?? "" },
    });
  } catch (e) {
    return { outcome: "failed", detail: `can't start: ${errorMessage(e)}` };
  }
  const finished = Promise.all([new Response(proc.stdout as ReadableStream).text(), new Response(proc.stderr as ReadableStream).text(), proc.exited]);
  const result = await withTimeout(finished, timeoutMs);
  if (result === TIMEOUT) { proc.kill("SIGKILL"); return { outcome: "failed", detail: `timed out after ${timeoutMs}ms` }; }

  const [stdout, stderr, code] = result;
  const output = stdout.trim();
  if (code !== 0) {
    const said = stderr.trim().split("\n").at(-1);
    return { outcome: "failed", detail: `exited with ${code}${said ? `: ${said}` : ""}` };
  }
  if (output === "") return { outcome: "deferred" };
  if (!isReportedState(output)) return { outcome: "failed", detail: `printed "${output.slice(0, 60)}", not one of ${REPORTED_STATES.join(", ")}` };
  return { outcome: "decided", state: output };
}

export async function readPayload(timeoutMs = 1000): Promise<Uint8Array> {
  if (process.stdin.isTTY) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  const reader = Bun.stdin.stream().getReader();
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const next = await withTimeout(reader.read(), remaining);
    if (next === TIMEOUT || next.done) break;
    chunks.push(next.value);
  }
  reader.releaseLock();
  return Buffer.concat(chunks);
}

export const logPath = (env: NodeJS.ProcessEnv = process.env) => join(stateDir(env), "resolvers.log");

export function log(line: string, env: NodeJS.ProcessEnv = process.env): void {
  try { mkdirSync(stateDir(env), { recursive: true }); appendFileSync(logPath(env), `${new Date().toISOString()} ${line}\n`); } catch {}
}

export function logFailures(input: ResolveInput, attempts: Attempt[], env: NodeJS.ProcessEnv = process.env): void {
  for (const a of attempts) {
    if (a.outcome === "failed") log(`pane=${input.pane || "-"} source=${input.source ?? "-"} reported=${input.reported} resolver #${a.index + 1} (${a.resolver.command}): ${a.detail}`, env);
  }
}
