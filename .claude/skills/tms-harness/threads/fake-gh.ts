// A fake gh for the thread commands' tests. Not a test of its own.
import { expect } from "bun:test";
import type { Gh } from "../shared.ts";

// One recorded gh call: the GraphQL document and its variables.
export type Call = { query: string; vars: Record<string, string> };

export function parseCall(args: string[]): Call {
  expect(args.slice(0, 2)).toEqual(["api", "graphql"]);
  const call: Call = { query: "", vars: {} };
  for (let i = 2; i < args.length; i += 2) {
    expect(["-f", "-F"]).toContain(args[i]!);
    const pair = args[i + 1]!;
    const at = pair.indexOf("=");
    const key = pair.slice(0, at);
    const value = pair.slice(at + 1);
    if (key === "query") call.query = value;
    else call.vars[key] = value;
  }
  return call;
}

// A fake gh runner. `answer` returns the `data` of the response for a call.
export function fakeGh(answer: (call: Call) => unknown): { gh: Gh; calls: Call[] } {
  const calls: Call[] = [];
  const gh: Gh = async (args) => {
    const call = parseCall(args);
    calls.push(call);
    return { exitCode: 0, stdout: JSON.stringify({ data: answer(call) }), stderr: "" };
  };
  return { gh, calls };
}

export function failingGh(message: string): { gh: Gh; calls: number } {
  const state = {
    calls: 0,
    gh: (async () => {
      state.calls++;
      return { exitCode: 1, stdout: "", stderr: `${message}\n` };
    }) as Gh,
  };
  return state;
}

export const LINK = "https://github.test/arrakis/pull/42#discussion_r";
export const comment = (author: string, body: string, url = `${LINK}0`) => ({
  author: { login: author },
  body,
  url,
});
export const onePage = (nodes: unknown[]) => ({
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});
export const threadNode = (
  id: string,
  over: { isResolved?: boolean; path?: string; line?: number | null; comments?: unknown } = {},
) => ({
  id,
  isResolved: false,
  path: "src/spice.ts",
  subjectType: "LINE",
  line: 7,
  originalLine: 7,
  comments: onePage([comment("stilgar", "Finding: the count is off by one")]),
  ...over,
});
export const threadsPage = (nodes: unknown[], next: string | null = null) => ({
  repository: {
    pullRequest: {
      reviewThreads: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes },
    },
  },
});
