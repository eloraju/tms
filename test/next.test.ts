import { describe, expect, test } from "bun:test";
import { nextStep } from "../src/commands/next";
import type { NeedyPane } from "../src/needs";

const arrakis: NeedyPane = { session: "arrakis", pane: "%1", state: "waiting", since: 100 };
const caladan: NeedyPane = { session: "caladan", pane: "%5", state: "done", since: 200 };

describe("nextStep", () => {
  test("goes to the pane nextPane picks", () => {
    expect(nextStep([arrakis, caladan], "%1")).toEqual({ go: caladan });
    expect(nextStep([arrakis, caladan], null)).toEqual({ go: arrakis });
  });

  test("nothing on the list: says nothing needs you", () => {
    expect(nextStep([], "%1")).toEqual({ message: "tms: nothing needs you" });
    expect(nextStep([], null)).toEqual({ message: "tms: nothing needs you" });
  });

  test("only the pane on screen: says nothing else needs you", () => {
    expect(nextStep([arrakis], "%1")).toEqual({ message: "tms: nothing else needs you" });
  });
});
