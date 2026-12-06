// thread_resolve: resolve threads whose last reply starts with "Accepted:".
import { message, texts, type Gh, type Tool } from "../shared.ts";
import { ACCEPT_WORD, firstWord, graphql, THREAD_INPUT } from "./shared.ts";

const RESOLVE_MUTATION = `mutation($thread:ID!){
  resolveReviewThread(input:{threadId:$thread}){thread{id isResolved}}
}`;

function lastReplyQuery(count: number): string {
  const one = (i: number) =>
    `t${i}: node(id:$t${i}){... on PullRequestReviewThread{id comments(last:1){nodes{body}}}}`;
  const vars = Array.from({ length: count }, (_, i) => `$t${i}:ID!`).join(",");
  return `query(${vars}){\n  ${Array.from({ length: count }, (_, i) => one(i)).join("\n  ")}\n}`;
}

/**
 * Resolves each thread named. Every one must have a last reply that starts
 * with "Accepted:"; when one does not, none is resolved. When GitHub fails
 * part of the way, the error says which threads were resolved before it.
 */
export async function resolve(gh: Gh, threads: string[]): Promise<{ resolved: string[] }> {
  const ids = [...new Set(threads)];
  if (ids.length === 0) throw new Error("threads is empty: give at least one thread, with its id from thread_list");
  const data = await graphql<
    Record<string, { id?: string; comments?: { nodes: { body: string }[] } } | null>
  >(gh, lastReplyQuery(ids.length), Object.fromEntries(ids.map((id, i) => [`t${i}`, id])));
  const refused: string[] = [];
  ids.forEach((id, i) => {
    const comments = data[`t${i}`]?.comments;
    if (!comments) throw new Error(`${id} is not a review thread`);
    if (firstWord(comments.nodes[0]?.body ?? "") !== ACCEPT_WORD) refused.push(id);
  });
  if (refused.length > 0) {
    throw new Error(
      `nothing resolved: the last reply does not start with "${ACCEPT_WORD}" on ${refused.join(", ")}; ` +
        `call thread_resolve again without ${refused.length === 1 ? "it" : "them"}`,
    );
  }
  const resolved: string[] = [];
  for (const id of ids) {
    try {
      await graphql(gh, RESOLVE_MUTATION, { thread: id });
    } catch (error) {
      const left = ids.slice(resolved.length + 1);
      throw new Error(
        `${message(error)}; failed on ${id}; resolved before it: ${resolved.join(", ") || "none"}` +
          (left.length > 0 ? `; not tried: ${left.join(", ")}` : ""),
      );
    }
    resolved.push(id);
  }
  return { resolved };
}

export const tool: Tool = {
  name: "thread_resolve",
  description:
    'Resolves review threads. The last reply of each must start with "Accepted:"; when ' +
    "one does not, none is resolved. Take the threads' ids from thread_list.",
  inputSchema: {
    type: "object",
    properties: {
      threads: { type: "array", items: THREAD_INPUT, minItems: 1, description: "The threads." },
    },
    required: ["threads"],
    additionalProperties: false,
  },
  handler: ({ gh }, input) => resolve(gh, texts(input, "threads")),
  beforeRetry: "call thread_list before you call thread_resolve again",
};
