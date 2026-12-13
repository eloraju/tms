import { expect, test } from "bun:test";
import { selectedOf, toggleSelection, type Selection } from "../src/ui/tree-state";

const toggled = (ids: string[], from: Selection = []) => ids.reduce(toggleSelection, from);

test("Scenario: The last selected is the most recent one still selected", () => {
  expect(toggled(["$1", "$2", "$3", "$3"])).toEqual(["$1", "$2"]);
});

test("a session is added as the last selected, also when it was selected before", () => {
  expect(toggled(["$1", "$2", "$1", "$1"])).toEqual(["$2", "$1"]);
});

test("toggling leaves the selection it was given as it is", () => {
  const selection: Selection = ["$1"];
  expect(toggleSelection(selection, "$2")).toEqual(["$1", "$2"]);
  expect(toggleSelection(selection, "$1")).toEqual([]);
  expect(selection).toEqual(["$1"]);
});

test("Scenario: A session that ended is not among the selected, and a renamed one still is", () => {
  const sessions = [
    { id: "$3", name: "scratch" },
    { id: "$2", name: "impl-quotas-renamed" },
  ];
  expect(selectedOf(["$1", "$2"], sessions)).toEqual([{ id: "$2", name: "impl-quotas-renamed" }]);
});

test("the selected sessions come in the order of selecting, whatever the order of the sessions", () => {
  const sessions = [{ id: "$1" }, { id: "$2" }, { id: "$3" }];
  expect(selectedOf(["$3", "$1"], sessions)).toEqual([{ id: "$3" }, { id: "$1" }]);
  expect(selectedOf([], sessions)).toEqual([]);
});
