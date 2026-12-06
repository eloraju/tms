import { describe, expect, test } from "bun:test";
import { failingGh, fakeGh } from "./fake-gh.ts";
import { reply, replyWord } from "./reply.ts";
import { MARK } from "../comments/mark.ts";
import { FIRST_WORDS, REPLY_WORDS } from "./shared.ts";

describe("reply", () => {
  function replying(reviewState = "COMMENTED") {
    return fakeGh((call) =>
      call.query.includes("submitPullRequestReview")
        ? { submitPullRequestReview: { pullRequestReview: { id: "R2" } } }
        : {
            addPullRequestReviewThreadReply: {
              comment: { id: "C5", pullRequestReview: { id: "R2", state: reviewState } },
            },
          },
    );
  }

  test("refuses a word that is not on the list, naming the allowed words", async () => {
    const { gh, calls } = replying();
    const attempt = reply(gh, "T1", { as: "Done", body: "all good" });
    await expect(attempt).rejects.toThrow('"Done"');
    const message = await attempt.catch((e: Error) => e.message);
    for (const word of REPLY_WORDS) expect(message).toContain(word);
    expect(calls).toHaveLength(0);
  });

  test("refuses Finding, which only open writes", async () => {
    const { gh, calls } = replying();
    const message = await reply(gh, "T1", { as: "Finding:", body: "another one" }).catch(
      (e: Error) => e.message,
    );
    expect(message).toContain("allowed: Accepted:, Still disagree:, Fix:");
    expect(message).not.toContain("allowed: Finding:");
    expect(calls).toHaveLength(0);
  });

  test("adds a reply that starts with the word", async () => {
    const { gh, calls } = replying();
    const result = await reply(gh, "T1", { as: "Fix:", body: "abc1234" });
    expect(result).toEqual({ id: "C5", body: "Fix: abc1234" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.query).toContain("addPullRequestReviewThreadReply");
    expect(calls[0]!.vars).toEqual({ thread: "T1", body: "Fix: abc1234\n<!-- tms-harness -->" });
  });

  // Scenario: A thread reply is marked
  test('posts a reply as "Fix:" that starts with "Fix:" and ends with the mark, and answers with the body as it reads', async () => {
    const { gh, calls } = replying();
    const result = await reply(gh, "T1", { as: "Fix:", body: "abc1234" });
    const posted = calls[0]!.vars.body!;
    expect(posted).toStartWith("Fix:");
    expect(posted).toEndWith(`\n${MARK}`);
    expect(result.body).toBe("Fix: abc1234");
  });

  test("refuses a reply whose body is only the mark, before GitHub", async () => {
    const { gh, calls } = replying();
    await expect(reply(gh, "T1", { as: "Fix:", body: MARK })).rejects.toThrow("the body is empty");
    expect(calls).toHaveLength(0);
  });

  test("does not mark twice a reply whose body already ends with the mark", async () => {
    const { gh, calls } = replying();
    await reply(gh, "T1", { as: "Fix:", body: `abc1234\n${MARK}` });
    expect(calls[0]!.vars.body).toBe(`Fix: abc1234\n${MARK}`);
  });

  test("adds a reply as sent back, named loosely", async () => {
    const { gh, calls } = replying();
    const result = await reply(gh, "T1", { as: "sent back", body: "the count is still wrong" });
    expect(result.body).toBe("Sent back: the count is still wrong");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.vars).toEqual({ thread: "T1", body: "Sent back: the count is still wrong\n<!-- tms-harness -->" });
  });

  test("supplies the spelling for a loosely named word", () => {
    expect(replyWord("fix")).toBe("Fix:");
    expect(replyWord("still-disagree")).toBe("Still disagree:");
    expect(replyWord("change request")).toBe("Change request:");
    expect(replyWord("FOLLOW-UP:")).toBe("Follow-up:");
    expect(replyWord("for_the_developer")).toBe("For the developer:");
    expect(replyWord(" Fix: ")).toBe("Fix:");
  });

  test("accepts every word on the list except Finding", () => {
    const all = Object.values(FIRST_WORDS).flat();
    expect(all).toHaveLength(11);
    for (const word of all) {
      if (word === "Finding:") expect(() => replyWord(word)).toThrow();
      else expect(replyWord(word)).toBe(word);
    }
  });

  test("submits the review when GitHub left the reply pending", async () => {
    const { gh, calls } = replying("PENDING");
    await reply(gh, "T1", { as: "ruling", body: "the reviewer is right" });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.vars).toEqual({ review: "R2" });
  });
});

describe("reply with a failing gh call", () => {
  test("fails with gh's message", async () => {
    const message = "GraphQL: Could not resolve to a node with the global id of 'T1'";
    await expect(reply(failingGh(message).gh, "T1", { as: "fix", body: "abc1234" })).rejects.toThrow(
      message,
    );
  });
});
