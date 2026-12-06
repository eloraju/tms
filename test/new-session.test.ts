import { describe, expect, test } from "bun:test";
import { createFailure, nameProblem, startDirectory } from "../src/new-session";

describe("nameProblem", () => {
  const existing = ["arrakis", "giedi"];

  test("a free name is fine", () => {
    expect(nameProblem("caladan", existing)).toBeNull();
  });

  test("an empty name isn't reported: the caller ignores it", () => {
    expect(nameProblem("", existing)).toBeNull();
  });

  test('"." and ":" are rejected, not sanitised', () => {
    expect(nameProblem("spice.harvest", existing)).toBe('can\'t contain "." or ":"');
    expect(nameProblem("ix:richese", existing)).toBe('can\'t contain "." or ":"');
  });

  test("a taken name is rejected", () => {
    expect(nameProblem("arrakis", existing)).toBe('session "arrakis" exists');
  });

  test("names match case-sensitively, as tmux does", () => {
    expect(nameProblem("Arrakis", existing)).toBeNull();
  });
});

describe("startDirectory", () => {
  const options = { directory: "/home/u", startIn: "default", switch: true } as const;
  const highlighted = { path: "/home/u/repos/dune/arrakis" };

  test('"default" uses the configured directory', () => {
    expect(startDirectory(options, highlighted)).toBe("/home/u");
  });

  test('"highlighted" uses the highlighted session\'s path', () => {
    expect(startDirectory({ ...options, startIn: "highlighted" }, highlighted)).toBe("/home/u/repos/dune/arrakis");
  });

  test('"highlighted" with nothing highlighted falls back to the configured directory', () => {
    expect(startDirectory({ ...options, startIn: "highlighted" }, undefined)).toBe("/home/u");
  });
});

describe("createFailure", () => {
  test("tmux's duplicate session error reads like the name check's", () => {
    const e = new Error("tmux new-session: duplicate session: arrakis");
    expect(createFailure(e, "arrakis")).toBe('session "arrakis" exists');
  });

  test("other errors come through as they are", () => {
    expect(createFailure(new Error("tmux new-session: no server running"), "caladan")).toBe(
      "tmux new-session: no server running",
    );
    expect(createFailure("boom", "caladan")).toBe("boom");
  });
});
