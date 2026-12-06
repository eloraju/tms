// Watching a PR: pr_watch starts a watch and returns at once; a timer of the
// mod (pr/watch.ts) then reads the PR outside the model and starts a turn
// only when someone other than a harness session changed it, or it merged
// or closed. pr_unwatch ends a watch.
//
// The handlers here read the PR with gh and keep the watch through the
// call's watches, which the engine serves; neither handler starts a timer.
import { maybeWholeNumber, wholeNumber, type Tool } from "../shared.ts";
import { ids } from "./new-items.ts";
import { readView } from "./read-view.ts";

export const DEFAULT_INTERVAL_SECONDS = 120;
export const MIN_INTERVAL_SECONDS = 30;

const NUMBER_INPUT = { type: "integer", minimum: 1, description: "The number of the PR." };

export const watchTool: Tool = {
  name: "pr_watch",
  description:
    "Watches a PR in the background and returns at once; end your turn after it. A timer of the " +
    "mod reads the PR outside the model and starts a turn in this session (or sends to the " +
    "subagent that called it) only when the PR has a new comment, review, review comment or " +
    "commit that no harness session made, or has merged or closed; a merged or closed PR ends " +
    "its watch. What is on the PR when it is called counts as seen. A commit is new by its " +
    "oid, so after a rebase a commit without the harness's trailer wakes the session once " +
    "more. Refuses a PR that is not open or that gh cannot read.",
  inputSchema: {
    type: "object",
    properties: {
      number: NUMBER_INPUT,
      intervalSeconds: {
        type: "integer",
        minimum: MIN_INTERVAL_SECONDS,
        description: `How often to read the PR, in seconds: at least ${MIN_INTERVAL_SECONDS}, ${DEFAULT_INTERVAL_SECONDS} when left out.`,
      },
    },
    required: ["number"],
    additionalProperties: false,
  },
  handler: async ({ gh }, input, { agentId, watches }) => {
    const number = wholeNumber(input, "number");
    const intervalSeconds = maybeWholeNumber(input, "intervalSeconds") ?? DEFAULT_INTERVAL_SECONDS;
    if (intervalSeconds < MIN_INTERVAL_SECONDS) {
      throw new Error(`intervalSeconds must be at least ${MIN_INTERVAL_SECONDS}, got ${intervalSeconds}`);
    }
    const view = await readView(gh, number);
    if (view.state !== "OPEN") {
      throw new Error(`PR #${number} is ${view.state.toLowerCase()}, so there is nothing to watch for: only an open PR is watched`);
    }
    const before = await watches.get(number);
    await watches.add({ number, intervalSeconds, ...(agentId === undefined ? {} : { agentId }), seen: ids(view) });
    const said = `Watching #${number} every ${intervalSeconds} seconds`;
    return before === undefined ? said : `${said}, in place of the watch every ${before.intervalSeconds} seconds`;
  },
};

export const unwatchTool: Tool = {
  name: "pr_unwatch",
  description: "Ends the watch pr_watch started on a PR. For a PR with no watch it says so and changes nothing.",
  inputSchema: {
    type: "object",
    properties: { number: NUMBER_INPUT },
    required: ["number"],
    additionalProperties: false,
  },
  handler: async (_, input, { watches }) => {
    const number = wholeNumber(input, "number");
    return (await watches.remove(number)) ? `Stopped watching #${number}` : `There is no watch on #${number}`;
  },
};

export const prTools: readonly Tool[] = [watchTool, unwatchTool];
