// A fake PR for the watch's tests, as gh gives it. Not a test of its own.
import { MARK } from "../comments/mark.ts";

export const URL = "https://github.test/caladan/pull/7";

export type Fake = {
  state: string;
  comments: { id: string; author: { login: string }; body: string; url: string }[];
  reviews: { id: string; author: { login: string }; body: string; state: string }[];
  commits: { oid: string; messageHeadline: string; messageBody: string; authors: { login: string; name: string }[] }[];
  threadComments: { id: number; html_url: string; user: { login: string }; body: string }[];
};

export const emptyPr = (): Fake => ({ state: "OPEN", comments: [], reviews: [], commits: [], threadComments: [] });

let next = 1;
export const comment = (login: string, body: string) => {
  const id = `IC_${next++}`;
  return { id, author: { login }, body, url: `${URL}#issuecomment-${id}` };
};
export const ourComment = (body: string) => comment("jessica", `${body}\n${MARK}`);
export const review = (login: string, body: string, state = "COMMENTED") => ({ id: `PRR_${next++}`, author: { login }, body, state });
export const threadComment = (login: string, body: string) => {
  const id = next++;
  return { id, html_url: `${URL}#discussion_r${id}`, user: { login }, body };
};
export const commit = (headline: string, body = "") => ({
  oid: `${next++}`.padStart(7, "a"),
  messageHeadline: headline,
  messageBody: body,
  authors: [{ login: "jessica", name: "Duncan Idaho" }],
});
export const ourCommit = (headline: string) => commit(headline, "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>");

/** What gh prints for the fake PR: `gh pr view` and the review comments' pages. */
export function ghAnswer(pr: Fake, args: readonly string[]): unknown {
  if (args[0] === "pr" && args[1] === "view") {
    const { threadComments: _, ...view } = pr;
    return { url: URL, ...view };
  }
  if (args[0] === "api" && args.some((a) => a.includes("/pulls/"))) return [pr.threadComments];
  return { exitCode: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` };
}
