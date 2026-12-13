import { describe, expect, test } from "bun:test";
import { filterSessions, sortSessions } from "../src/ui/list";
import { moreUrgent } from "../src/tmux";
import { session } from "./fixtures";

describe("pinned sessions", () => {
  // lastAttached and activity both follow the second argument; name is alphabetical.
  const sessions = [
    session("kaitain", 900),
    session("caladan", 100),
    session("ix", 800, { agent: { state: "waiting", since: 10, tasks: null } }),
    session("giedi", 300),
    session("arrakis", 200),
    session("tleilax", 50),
  ];
  // As pinOrder gives them: arrakis, then giedi, then caladan.
  const pins = new Map([
    ["arrakis", 0],
    ["giedi", 1],
    ["caladan", 2],
  ]);

  test.each(["lastAttached", "activity"] as const)("under %s: pinned first in pin order, then the rest by time", (key) => {
    expect(sortSessions(sessions, key, pins).map((s) => s.name)).toEqual([
      "arrakis",
      "giedi",
      "caladan",
      "kaitain",
      "ix",
      "tleilax",
    ]);
  });

  test("under name: pinned first in pin order, then the rest by name", () => {
    expect(sortSessions(sessions, "name", pins).map((s) => s.name)).toEqual([
      "arrakis",
      "giedi",
      "caladan",
      "ix",
      "kaitain",
      "tleilax",
    ]);
  });

  test("the agent state of unpinned sessions plays no part", () => {
    // ix has a waiting agent the pins don't list; it keeps its place by time.
    const order = sortSessions(sessions, "lastAttached", pins).map((s) => s.name);
    expect(order.indexOf("ix")).toBe(order.indexOf("kaitain") + 1);
  });

  test("without pins, the sort key alone", () => {
    expect(sortSessions(sessions, "lastAttached").map((s) => s.name)).toEqual([
      "kaitain",
      "ix",
      "giedi",
      "arrakis",
      "caladan",
      "tleilax",
    ]);
  });

  test("a query orders by match, pinned or not", () => {
    const sorted = sortSessions(sessions, "lastAttached", pins);
    // ix starts with the query, so it beats the pinned arrakis and giedi.
    expect(filterSessions(sorted, "i").map((m) => m.session.name)[0]).toBe("ix");
  });
});

test("moreUrgent prefers the more urgent state, then the older one", () => {
  const running = { state: "running", since: 1, tasks: null } as const;
  const waiting = { state: "waiting", since: 5, tasks: null } as const;
  const olderWaiting = { state: "waiting", since: 2, tasks: null } as const;
  expect(moreUrgent(running, waiting)).toBe(waiting);
  expect(moreUrgent(waiting, olderWaiting)).toBe(olderWaiting);
  expect(moreUrgent(null, running)).toBe(running);
  expect(moreUrgent(null, null)).toBeNull();
});
