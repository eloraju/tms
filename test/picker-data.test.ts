import { describe, expect, test } from "bun:test";
import { parseConfig } from "../src/config";
import type { Snapshot } from "../src/tmux";
import { read, type Sources } from "../src/tui";
import { session } from "./fixtures";

const snapshot: Sources["snapshot"] = async (): Promise<Snapshot> => ({
  sessions: [session("impl-quotas", 100, { tmsId: "id-quotas" }), session("scratch", 50, { tmsId: "id-scratch" })],
  current: null,
  status: "",
});

/** A store that holds a context for "impl-quotas", and counts how often it is read. */
function store() {
  let reads = 0;
  const contextPaths: Sources["contextPaths"] = async () => {
    reads++;
    return {
      paths: { pathOf: new Map([["id-quotas", ["Atreides", "Arrakis"]]]), descriptions: new Map() },
      problem: null,
    };
  };
  return { contextPaths, reads: () => reads };
}

const config = (views: string[]) => parseConfig(JSON.stringify({ views }), "").config;

describe("the picker's data", () => {
  test("Scenario: The store is left alone without the view", async () => {
    const s = store();
    const { data, problem } = await read(config(["list", "tree"]), { snapshot, contextPaths: s.contextPaths });
    expect(s.reads()).toBe(0);
    expect(problem).toBeNull();
    expect(data.sessions.map((x) => x.context)).toEqual([[], []]);
  });

  test("with the contexts view, the store gives each session its path", async () => {
    const s = store();
    const { data } = await read(config(["contexts", "list"]), { snapshot, contextPaths: s.contextPaths });
    expect(s.reads()).toBe(1);
    expect(data.sessions.map((x) => x.context)).toEqual([["Atreides", "Arrakis"], []]);
  });
});
