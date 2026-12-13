export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const pathEq = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((part, i) => part === b[i]);

export const pathStartsWith = (path: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= path.length && prefix.every((part, i) => path[i] === part);

export const formatPath = (path: readonly string[]): string => path.join(" / ");

export type JsonPayloadResult = { ok: true; value: unknown } | { ok: false; reason: "empty" | "invalid" };

export function parseJsonPayload(bytes: Uint8Array): JsonPayloadResult {
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  try { return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) }; }
  catch { return { ok: false, reason: "invalid" }; }
}

export const TIMEOUT = Symbol("timeout");

export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMEOUT>((done) => (timer = setTimeout(() => done(TIMEOUT), ms)));
  try { return await Promise.race([promise, deadline]); }
  finally { clearTimeout(timer); }
}

export function formatAge(seconds: number, style: "compact" | "spaced" = "compact"): string {
  const s = Math.max(0, Math.floor(seconds));
  const units: [number, string, string][] = [[60, "s", " s"], [3600, "m", " min"], [86400, "h", " h"], [Infinity, "d", " d"]];
  let divisor = 1;
  for (const [limit, compact, spaced] of units) {
    if (s < limit) return `${Math.floor(s / divisor)}${style === "compact" ? compact : spaced}`;
    divisor = limit;
  }
  return `${Math.floor(s / 86400)}${style === "compact" ? "d" : " d"}`;
}
