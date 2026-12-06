// What a watch reads of one PR: its URL and state, and everything on it as
// items, each with an id, whether a harness session made it, and the text to
// quote. Two gh calls: `gh pr view` for the comments, reviews and commits,
// and the review comments through `gh api`, which `gh pr view` does not give.
import { isOurs, unmark } from "../comments/mark.ts";
import { api } from "../comments/shared.ts";
import type { Gh } from "../shared.ts";

export type Kind = "comment" | "review" | "thread comment" | "commit";

export type Item = {
  /** Unique across kinds: the kind's prefix and GitHub's id, or a commit's oid. */
  id: string;
  kind: Kind;
  author: string;
  /** What to quote of it: a comment's or review's body without the mark, a commit's message. */
  text: string;
  url: string;
  /** A harness session made it: a body that ends with the mark, a commit with the harness's trailer. */
  ours: boolean;
};

export type State = "OPEN" | "MERGED" | "CLOSED";

export type View = { number: number; url: string; state: State; items: Item[] };

/** The trailer the harness's commits carry, as the system's attribution sets it. */
const TRAILER = /^Co-Authored-By: Claude\b/im;

/** Whether a commit's message carries the harness's attribution trailer. */
export function isOurCommit(message: string): boolean {
  return TRAILER.test(message);
}

type Author = { login: string } | null;
type RawView = {
  url: string;
  state: string;
  comments: { id: string; author: Author; body: string; url: string }[];
  reviews: { id: string; author: Author; body: string; state: string }[];
  commits: { oid: string; messageHeadline: string; messageBody: string; authors: { login?: string; name?: string }[] }[];
};
type RawThreadComment = { id: number; html_url: string; user: Author; body: string | null };

const login = (a: Author) => a?.login ?? "ghost";

/** The view from the two answers of gh, as `readView` reads them. */
export function parseView(number: number, view: RawView, threadComments: RawThreadComment[]): View {
  if (view.state !== "OPEN" && view.state !== "MERGED" && view.state !== "CLOSED") {
    throw new Error(`gh gave PR #${number} the state ${JSON.stringify(view.state)}, which is not OPEN, MERGED or CLOSED`);
  }
  const items: Item[] = [];
  for (const c of view.comments ?? []) {
    items.push({ id: `comment:${c.id}`, kind: "comment", author: login(c.author), text: unmark(c.body), url: c.url, ours: isOurs(c.body) });
  }
  for (const r of view.reviews ?? []) {
    // A pending review is not submitted yet: it is left out, so that its
    // id is not seen before it is. A review with no body of its own, only
    // commented, is the wrapper of its thread comments, which are items of
    // their own. An approval or a request for changes is news even with no
    // body.
    if (r.state === "PENDING") continue;
    if (r.body.trim() === "" && r.state === "COMMENTED") continue;
    const text = r.body.trim() === "" ? r.state.toLowerCase().replace("_", " ") : unmark(r.body);
    items.push({ id: `review:${r.id}`, kind: "review", author: login(r.author), text, url: view.url, ours: isOurs(r.body) });
  }
  for (const c of threadComments) {
    const body = c.body ?? "";
    items.push({ id: `thread comment:${c.id}`, kind: "thread comment", author: login(c.user), text: unmark(body), url: c.html_url, ours: isOurs(body) });
  }
  for (const c of view.commits ?? []) {
    const message = c.messageBody ? `${c.messageHeadline}\n\n${c.messageBody}` : c.messageHeadline;
    const author = c.authors[0]?.login || c.authors[0]?.name || "unknown";
    items.push({ id: `commit:${c.oid}`, kind: "commit", author, text: c.messageHeadline, url: `${view.url}/commits/${c.oid}`, ours: isOurCommit(message) });
  }
  return { number, url: view.url, state: view.state, items };
}

function said(out: { exitCode: number; stdout: string; stderr: string }): string {
  return out.stderr.trim() || out.stdout.trim() || `gh exited with ${out.exitCode}`;
}

function json<T>(stdout: string): T {
  try {
    return JSON.parse(stdout) as T;
  } catch {
    throw new Error(`gh returned something that is not JSON: ${stdout.trim().slice(0, 200)}`);
  }
}

/** Reads the PR once; a PR gh cannot read throws what gh said. */
export async function readView(gh: Gh, number: number): Promise<View> {
  const viewed = await gh(["pr", "view", String(number), "--json", "url,state,comments,reviews,commits"]);
  if (viewed.exitCode !== 0) {
    const why = said(viewed);
    const hint = /no pull requests? found|Could not resolve to a PullRequest/i.test(why) ? `; is there a PR #${number} in this repository?` : "";
    throw new Error(`gh cannot read PR #${number}: ${why}${hint}`);
  }
  const view = json<RawView>(viewed.stdout);
  // --slurp wraps the pages in one array, so each page is read whole; api
  // says when gh is too old for it.
  let pages: RawThreadComment[][];
  try {
    pages = await api<RawThreadComment[][]>(gh, number, ["--paginate", "--slurp", `repos/{owner}/{repo}/pulls/${number}/comments?per_page=100`]);
  } catch (error) {
    throw new Error(`gh cannot read the review comments of PR #${number}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error(`gh returned the review comments of PR #${number} in a shape that is not a list of pages`);
  }
  return parseView(number, view, pages.flat());
}
