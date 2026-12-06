// A fake gh for the comment commands' tests. Not a test of its own.
import type { Gh, Ran } from "../shared.ts";

/** A fake gh runner: `answer` gets the arguments after "gh" and returns what gh prints, or a failed run. */
export function fakeGh(answer: (args: string[]) => unknown): { gh: Gh; calls: string[][] } {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    const out = answer(args);
    if (out && typeof out === "object" && "exitCode" in out) return out as Ran;
    return { exitCode: 0, stdout: JSON.stringify(out), stderr: "" };
  };
  return { gh, calls };
}

/** The body a post sent: the value of its `-f body=` field. */
export function postedBody(args: string[]): string {
  const at = args.indexOf("-f");
  const field = args[at + 1]!;
  if (at < 0 || !field.startsWith("body=")) throw new Error(`no body field in gh ${args.join(" ")}`);
  return field.slice("body=".length);
}

let next = 1;
/** One comment as GitHub's REST API gives it. */
export const raw = (login: string, body: string, created = "2026-12-04T08:00:00Z", id = next++) => ({
  id,
  html_url: `https://github.test/arrakis/issues/7#issuecomment-${id}`,
  user: { login },
  created_at: created,
  body,
});
