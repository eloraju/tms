// What the comment tools share: the REST call through gh, which kind of
// object a number is, the posting, the listing and the editing. There are
// two kinds, an issue and a PR, and a tool for each kind to post and to
// list; each refuses a number of the other kind and names the tool for it.
// One tool edits a comment of either kind, as GitHub keeps both in one
// place. The mark is in mark.ts, which the thread and PR tools use too.
import { message, STOPPED, STOPPED_EXIT, text, wholeNumber, type Gh, type Input, type Ran } from "../shared.ts";
import { isOurs, unmark, withMark } from "./mark.ts";

export type Kind = "issue" | "pr";

/** What each kind is called, the input that holds its number, and its tools. */
export const KINDS = {
  issue: { noun: "an issue", key: "issue", post: "issue_comment_post", list: "issue_comment_list" },
  pr: { noun: "a PR", key: "pr", post: "pr_comment_post", list: "pr_comment_list" },
} as const;

const other = (kind: Kind): Kind => (kind === "pr" ? "issue" : "pr");

/** The comments of an issue or PR; GitHub numbers both alike, and gh fills in the repository. */
export const commentsPath = (number: number) => `repos/{owner}/{repo}/issues/${number}/comments`;

/**
 * What gh said when it failed, with a hint for something that is not there,
 * named as `what` ("an issue #12"), or a gh that is too old.
 */
function failure(out: Ran, what: string): string {
  const said = out.stderr.trim() || out.stdout.trim() || `gh exited with ${out.exitCode}`;
  const hint = /\b404\b|Not Found/.test(said)
    ? `; is there ${what} in this repository?`
    : /unknown flag/.test(said)
      ? "; this tool needs gh 2.48 or later, so upgrade gh"
      : "";
  return `${said}${hint}`;
}

function parse<T>(out: Ran): T {
  try {
    return JSON.parse(out.stdout) as T;
  } catch {
    throw new Error(`gh returned something that is not JSON: ${out.stdout.trim().slice(0, 200)}`);
  }
}

/** Runs `gh api` and parses its JSON; a failure throws what gh said, with a hint for a number that is not there. */
export async function api<T>(gh: Gh, number: number, args: string[], noun = "an issue or PR"): Promise<T> {
  const out = await gh(["api", ...args]);
  if (out.exitCode !== 0) throw new Error(failure(out, `${noun} #${number}`));
  return parse<T>(out);
}

/**
 * Refuses a number of the other kind, naming the tool for it. GitHub's
 * issues endpoint answers for both kinds, and gives a PR `pull_request`.
 */
export async function ensureKind(gh: Gh, number: number, kind: Kind, act: "post" | "list"): Promise<void> {
  const found = await api<{ pull_request?: unknown }>(gh, number, [`repos/{owner}/{repo}/issues/${number}`], KINDS[kind].noun);
  const is: Kind = found.pull_request == null ? "issue" : "pr";
  if (is !== kind) {
    throw new Error(`#${number} is ${KINDS[is].noun}, not ${KINDS[kind].noun}: call ${KINDS[other(kind)][act]} for it.`);
  }
}

// ---- posting ----

export type Posted = { id: number; url: string };

/** The text, ended with a full stop unless it ends with one already. */
const sentence = (said: string) => {
  const text = said.trim();
  return `${text}${/[.?!]$/.test(text) ? "" : "."}`;
};

/**
 * A refusal from before anything reached GitHub's write, or one GitHub
 * answered without writing: it says so, as `nothing` ("Nothing was
 * posted."). A run that did not start or was stopped, before the write,
 * is said in other words, so that the refusal does not also say the write
 * may have been made.
 */
function nothingWritten(said: string, write: string, nothing: string): Error {
  return new Error(`${sentence(said.split(STOPPED).join(`did not start, or was stopped, before the ${write}`))} ${nothing}`);
}

const nothingPosted = (said: string) => nothingWritten(said, "post", "Nothing was posted.");

/** A refusal after the post reached GitHub, when the answer does not show whether it was taken. */
function mayHavePosted(kind: Kind, said: string): Error {
  return new Error(`${sentence(said)} The comment may have been posted, so ${beforeRetry(kind)}.`);
}

/**
 * Posts the body on the number in `input` with the mark as its last line,
 * added once, once the number is known to be of `kind`.
 */
export async function post(gh: Gh, kind: Kind, input: Input): Promise<Posted> {
  let number: number;
  let marked: string;
  try {
    number = wholeNumber(input, KINDS[kind].key);
    marked = withMark(text(input, "body"));
    await ensureKind(gh, number, kind, "post");
  } catch (error) {
    throw nothingPosted(message(error));
  }
  const out = await gh(["api", "-X", "POST", commentsPath(number), "-f", `body=${marked}`]);
  if (out.exitCode !== 0) {
    const said = failure(out, `${KINDS[kind].noun} #${number}`);
    // Only GitHub's own refusal of the request (a 4xx) shows nothing was
    // posted. A stopped run already gets the retry advice from the refusal.
    if (out.exitCode === STOPPED_EXIT) throw new Error(said);
    if (/\bHTTP 4\d\d\b/.test(said)) throw nothingPosted(said);
    throw mayHavePosted(kind, said);
  }
  let made: { id?: number; html_url?: string };
  try {
    made = parse(out);
  } catch (error) {
    throw mayHavePosted(kind, message(error));
  }
  if (typeof made.id !== "number" || typeof made.html_url !== "string") {
    throw mayHavePosted(kind, `GitHub answered the post on #${number} without the comment's id and URL`);
  }
  return { id: made.id, url: made.html_url };
}

/** The input of a post tool. */
export function postInput(kind: Kind): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      [KINDS[kind].key]: numberInput(kind),
      body: { type: "string", description: "The comment, in Markdown. The mark is added for you." },
    },
    required: [KINDS[kind].key, "body"],
    additionalProperties: false,
  };
}

/** What to check before posting again after a run that was stopped. */
export const beforeRetry = (kind: Kind) => `call ${KINDS[kind].list} with ours before you call ${KINDS[kind].post} again`;

// ---- editing ----

/** One comment of an issue or PR; GitHub keeps both kinds' comments in one place. */
export const commentPath = (id: number) => `repos/{owner}/{repo}/issues/comments/${id}`;

/** What to check before editing again after a run that was stopped. */
export const beforeEditRetry = "call issue_comment_list or pr_comment_list with ours before you call comment_edit again";

const nothingChanged = (said: string) => nothingWritten(said, "edit", "Nothing was changed.");

/** A refusal after the edit reached GitHub, when the answer does not show whether it was taken. */
function mayHaveEdited(said: string): Error {
  return new Error(`${sentence(said)} The edit may have been made, so ${beforeEditRetry}.`);
}

/**
 * Edits the comment in `input` to the new body with the mark as its last
 * line, added once, once the comment is known to carry the mark: a session
 * edits only its own comments, never the developer's.
 */
export async function edit(gh: Gh, input: Input): Promise<Posted> {
  let id: number;
  let marked: string;
  try {
    id = wholeNumber(input, "comment");
    marked = withMark(text(input, "body"));
    const out = await gh(["api", commentPath(id)]);
    if (out.exitCode !== 0) throw new Error(failure(out, `a comment ${id}`));
    const found = parse<{ body?: string | null }>(out);
    if (!isOurs(found.body ?? "")) {
      throw new Error(`comment ${id} is not a session's: it does not end with the mark, and a session edits only its own`);
    }
  } catch (error) {
    throw nothingChanged(message(error));
  }
  const out = await gh(["api", "-X", "PATCH", commentPath(id), "-f", `body=${marked}`]);
  if (out.exitCode !== 0) {
    const said = failure(out, `a comment ${id}`);
    // As for a post: only GitHub's own refusal (a 4xx) shows nothing changed.
    if (out.exitCode === STOPPED_EXIT) throw new Error(said);
    if (/\bHTTP 4\d\d\b/.test(said)) throw nothingChanged(said);
    throw mayHaveEdited(said);
  }
  let made: { id?: number; html_url?: string };
  try {
    made = parse(out);
  } catch (error) {
    throw mayHaveEdited(message(error));
  }
  if (typeof made.id !== "number" || typeof made.html_url !== "string") {
    throw mayHaveEdited(`GitHub answered the edit of comment ${id} without the comment's id and URL`);
  }
  return { id: made.id, url: made.html_url };
}

/** The input of the edit tool. */
export const editInput: Record<string, unknown> = {
  type: "object",
  properties: {
    comment: {
      type: "integer",
      minimum: 1,
      description: "The comment's id, as issue_comment_list or pr_comment_list gives it.",
    },
    body: { type: "string", description: "The comment's new text, in Markdown. The mark is added for you." },
  },
  required: ["comment", "body"],
  additionalProperties: false,
};

// ---- listing ----

export type Comment = {
  id: number;
  url: string;
  author: string;
  created: string;
  /** The body ends with the mark: a harness session posted it. */
  ours: boolean;
  /** The body without the mark. */
  body: string;
};

type Raw = { id: number; html_url: string; user: { login: string } | null; created_at: string; body: string | null };

/**
 * Every comment of the number, from every page, oldest first, once it is
 * known to be of `kind`; only ours, or only others', when `ours` is given.
 */
export async function list(gh: Gh, kind: Kind, number: number, opts: { ours?: boolean } = {}): Promise<Comment[]> {
  await ensureKind(gh, number, kind, "list");
  // --slurp wraps the pages in one array, so each page is read whole.
  const pages = await api<Raw[][]>(gh, number, ["--paginate", "--slurp", `${commentsPath(number)}?per_page=100`], KINDS[kind].noun);
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error(`gh returned the comments of #${number} in a shape that is not a list of pages`);
  }
  const comments = pages.flat().map(
    (c): Comment => ({
      id: c.id,
      url: c.html_url,
      author: c.user?.login ?? "ghost",
      created: c.created_at,
      ours: isOurs(c.body ?? ""),
      body: unmark(c.body ?? ""),
    }),
  );
  comments.sort((a, b) => a.created.localeCompare(b.created) || a.id - b.id);
  return opts.ours === undefined ? comments : comments.filter((c) => c.ours === opts.ours);
}

function maybeFlag(input: Input, key: string): boolean | undefined {
  const value = input[key];
  if (value == null) return undefined;
  if (typeof value !== "boolean") throw new Error(`${key} must be true or false, got ${JSON.stringify(value)}`);
  return value;
}

/** Lists the comments of the number in `input`, as a list tool's handler does. */
export const listFrom = (gh: Gh, kind: Kind, input: Input) =>
  list(gh, kind, wholeNumber(input, KINDS[kind].key), { ours: maybeFlag(input, "ours") });

/** The input of a list tool. */
export function listInput(kind: Kind): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      [KINDS[kind].key]: numberInput(kind),
      ours: {
        type: "boolean",
        description: "true for only the comments a harness session posted, false for only the others; leave out for all.",
      },
    },
    required: [KINDS[kind].key],
    additionalProperties: false,
  };
}

function numberInput(kind: Kind) {
  return {
    type: "integer",
    minimum: 1,
    description: kind === "pr" ? "The number of the PR." : "The number of the issue; it must not be a PR.",
  };
}
