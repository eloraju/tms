import { describe, expect, test } from "bun:test";
import { idsFromField, stringField, syncLog, tally, taskEvent } from "../src/tasks";

const log = (...events: string[]) => events.join(" ");

describe("tally", () => {
  test("ready out of total while tasks run", () => {
    expect(tally(log("+a", "+b", "+c", "-b"))).toEqual({ ready: 1, total: 3, running: ["a", "c"] });
  });

  test("nothing once every task has ended", () => {
    expect(tally(log("+a", "+b", "-a", "-b"))).toBeNull();
    expect(tally("")).toBeNull();
  });

  test("a start after everything ended begins a new round", () => {
    expect(tally(log("+a", "+b", "-a", "-b", "+c"))).toEqual({ ready: 0, total: 1, running: ["c"] });
  });

  test("a start while others run joins the round", () => {
    expect(tally(log("+a", "-a", "+b", "+c", "-b", "+d"))).toEqual({ ready: 1, total: 3, running: ["c", "d"] });
  });

  test("ends of unknown tasks and repeated events don't count twice", () => {
    expect(tally(log("-x", "+a", "+a", "+b", "-a", "-a"))).toEqual({ ready: 1, total: 2, running: ["b"] });
  });

  test("ignores junk in the log", () => {
    expect(tally("  +a  garbage + - +b ")).toEqual({ ready: 0, total: 2, running: ["a", "b"] });
  });
});

describe("syncLog", () => {
  test("tasks no longer listed have ended; the round's count is kept", () => {
    // b was cancelled without an end event.
    const synced = syncLog(log("+a", "+b", "+c", "-a"), ["c"]);
    expect(tally(synced)).toEqual({ ready: 2, total: 3, running: ["c"] });
  });

  test("listed tasks never seen starting are added", () => {
    expect(tally(syncLog(log("+a"), ["a", "z"]))).toEqual({ ready: 0, total: 2, running: ["a", "z"] });
  });

  test("empty when nothing runs", () => {
    expect(syncLog(log("+a", "+b"), [])).toBe("");
  });

  test("keeps only the current round", () => {
    expect(syncLog(log("+old", "-old", "+a", "+b", "-a"), ["b"])).toBe("+a +b -a");
  });
});

test("taskEvent keeps ids to one token", () => {
  expect(taskEvent("start", "ab c")).toBe("+abc");
  expect(taskEvent("end", "x")).toBe("-x");
});

describe("payload fields", () => {
  const payload = {
    agent_id: "a1",
    nested: { id: "n1" },
    background_tasks: [
      { id: "s1", type: "subagent", status: "running" },
      { id: "s2", type: "subagent", status: "completed" },
      { id: "s3" },
      "s4",
      { nope: true },
    ],
  };

  test("ids from an array of objects or strings, running only", () => {
    expect(idsFromField(payload, "background_tasks")).toEqual(["s1", "s3", "s4"]);
  });

  test("a type keeps only objects of that type", () => {
    const mixed = {
      background_tasks: [
        { id: "a1", type: "subagent", status: "running" },
        { id: "b1", type: "local_bash", status: "running" },
        "s4",
      ],
    };
    expect(idsFromField(mixed, "background_tasks", "subagent")).toEqual(["a1"]);
  });

  test("missing or non-array fields give null", () => {
    expect(idsFromField(payload, "nope")).toBeNull();
    expect(idsFromField(payload, "agent_id")).toBeNull();
  });

  test("string fields, dotted paths", () => {
    expect(stringField(payload, "agent_id")).toBe("a1");
    expect(stringField(payload, "nested.id")).toBe("n1");
    expect(stringField(payload, "nested.nope")).toBeNull();
  });
});
