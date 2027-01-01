// What the thread commands share: the first words, the GraphQL call, and
// publishing what GitHub left in a pending review.
import { message, STOPPED, type Gh } from "../shared.ts";

// The one list of first words. Skills name the outcome; this is the spelling.
export const FIRST_WORDS = {
  reviewer: ["Finding:", "Accepted:", "Still disagree:"],
  impl: ["Fix:", "Disagree:", "Change request:", "Fix forward:", "Follow-up:"],
  strategos: ["Ruling:", "For the developer:"],
  // Written by the chapter master, in the developer's words, when the
  // developer sends a ruling back to the implementing session.
  developer: ["Sent back:"],
} as const;

export type FirstWord = (typeof FIRST_WORDS)[keyof typeof FIRST_WORDS][number];

export const OPEN_WORD = "Finding:" satisfies FirstWord;
export const ACCEPT_WORD = "Accepted:" satisfies FirstWord;
const ALL_WORDS: readonly FirstWord[] = Object.values(FIRST_WORDS).flat();
// "Finding:" starts a thread, so it is written only by `open`.
export const REPLY_WORDS: readonly FirstWord[] = ALL_WORDS.filter((w) => w !== OPEN_WORD);

/** The first word a reply starts with, or null when it is not on the list. */
export function firstWord(body: string): FirstWord | null {
  const text = body.trimStart();
  return ALL_WORDS.find((w) => text.startsWith(w)) ?? null;
}

/**
 * Adds the first word to a body. A body that already starts with it, in any
 * case, gets the list's spelling and no second copy.
 */
export function withWord(word: FirstWord, body: string): string {
  let text = body.trim();
  if (text.toLowerCase().startsWith(word.toLowerCase())) text = text.slice(word.length).trim();
  if (text === "") throw new Error("the body is empty");
  return `${word} ${text}`;
}

type Fields = Record<string, string | number | undefined>;

// Runs one GraphQL document. String fields go as -f (raw), numbers as -F.
// `repo: true` adds $owner and $repo, which gh fills in from the current
// repository.
export async function graphql<T>(gh: Gh, query: string, fields: Fields, repo = false): Promise<T> {
  const args = ["api", "graphql", "-f", `query=${query}`];
  if (repo) args.push("-F", "owner={owner}", "-F", "repo={repo}");
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
  }
  const out = await gh(args);
  if (out.exitCode !== 0) {
    throw new Error(out.stderr.trim() || out.stdout.trim() || `gh exited with ${out.exitCode}`);
  }
  let parsed: { data?: T };
  try {
    parsed = JSON.parse(out.stdout) as { data?: T };
  } catch {
    throw new Error(`gh returned something that is not JSON: ${out.stdout.trim().slice(0, 200)}`);
  }
  if (!parsed.data) throw new Error("gh returned no data");
  return parsed.data;
}

/** The review a new comment landed in, as GraphQL selects it. */
export const REVIEW = "pullRequestReview{id state comments{totalCount}}";

export type ReviewRef =
  | { id: string; state: string; comments?: { totalCount: number } }
  | null
  | undefined;

const SUBMIT_MUTATION = `mutation($review:ID!){
  submitPullRequestReview(input:{pullRequestReviewId:$review,event:COMMENT}){pullRequestReview{id}}
}`;

// GitHub may put a new comment into a pending review, where nobody else
// sees it. Submitting that review publishes the comment. A pending review
// that holds more than the new comment was there before: it is somebody's
// unfinished draft, and it is not ours to submit.
export async function publish(gh: Gh, review: ReviewRef, what: string): Promise<void> {
  if (review?.state !== "PENDING") return;
  if ((review.comments?.totalCount ?? 1) > 1) {
    throw new Error(
      `${what} was added to a pending review that already held other comments, so it is not ` +
        "published. Finish that review on GitHub: if you submit it, this is published with it, " +
        "so do not call this tool again; if you discard it, this is deleted with it, so call this tool again",
    );
  }
  try {
    await graphql(gh, SUBMIT_MUTATION, { review: review.id });
  } catch (error) {
    // This says what to do instead of calling the tool again, so it does
    // not carry STOPPED, which would add the tool's note on a retry.
    throw new Error(
      `${what} was created but is still pending, in review ${review.id}; submit that review ` +
        `instead of calling this tool again: ${message(error).replace(STOPPED, "was stopped")}`,
    );
  }
}

// Schema parts the tools share.
export const PR_INPUT = { type: "integer", minimum: 1, description: "The number of the PR." };
export const THREAD_INPUT = {
  type: "string",
  description: 'The id of a thread, as thread_list gives it (it starts with "PRRT_").',
};
