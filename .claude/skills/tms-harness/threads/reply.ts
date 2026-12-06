// thread_reply: add a reply that starts with the word. The word may be named
// in any case, with or without its colon, with spaces or hyphens: "fix",
// "still-disagree", "Change request:".
import { unmark, withMark } from "../comments/mark.ts";
import { text, type Gh, type Tool } from "../shared.ts";
import {
  graphql,
  publish,
  REPLY_WORDS,
  REVIEW,
  THREAD_INPUT,
  withWord,
  type FirstWord,
  type ReviewRef,
} from "./shared.ts";

/**
 * The word as the list spells it, from any case, with or without the colon,
 * with spaces, hyphens or underscores. Refuses a word that is not a reply
 * word, naming the allowed ones.
 */
export function replyWord(name: string): FirstWord {
  const key = (s: string) => s.trim().toLowerCase().replace(/:$/, "").replace(/[-_\s]+/g, " ").trim();
  const word = REPLY_WORDS.find((w) => key(w) === key(name));
  if (!word) {
    throw new Error(`"${name}" is not a first word of a reply; allowed: ${REPLY_WORDS.join(", ")}`);
  }
  return word;
}

const REPLY_MUTATION = `mutation($thread:ID!,$body:String!){
  addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}){
    comment{id ${REVIEW}}
  }
}`;

/** Adds a reply that starts with the word and ends with the mark; answers with the body as it reads, without the mark. */
export async function reply(
  gh: Gh,
  thread: string,
  input: { as: string; body: string },
): Promise<{ id: string; body: string }> {
  const body = withWord(replyWord(input.as), unmark(input.body));
  const marked = withMark(body);
  const data = await graphql<{
    addPullRequestReviewThreadReply: {
      comment: { id: string; pullRequestReview: ReviewRef } | null;
    } | null;
  }>(gh, REPLY_MUTATION, { thread, body: marked });
  const comment = data.addPullRequestReviewThreadReply?.comment;
  if (!comment) throw new Error(`GitHub added no reply to thread ${thread}`);
  await publish(gh, comment.pullRequestReview, `reply ${comment.id}`);
  return { id: comment.id, body };
}

export const tool: Tool = {
  name: "thread_reply",
  description:
    "Adds a reply to a review thread. The reply starts with the first word you choose " +
    "in `as`, which is added for you, and ends with the hidden mark of a harness session, " +
    "as the comment tools add it. Take the thread's id from thread_list.",
  inputSchema: {
    type: "object",
    properties: {
      thread: THREAD_INPUT,
      as: { type: "string", enum: [...REPLY_WORDS], description: "The first word of the reply." },
      body: { type: "string", description: "The reply, without the first word." },
    },
    required: ["thread", "as", "body"],
    additionalProperties: false,
  },
  handler: ({ gh }, input) => reply(gh, text(input, "thread"), { as: text(input, "as"), body: text(input, "body") }),
  beforeRetry: "call thread_list before you call thread_reply again",
};
