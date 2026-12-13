import { describe, expect, test } from "bun:test";
import { nameColor } from "../src/ui/Rows";
import { parseConfig } from "../src/config";
import type { Agent } from "../src/tmux";

const { config } = parseConfig(null, "/cfg.json");
const { states } = config.agent;
const HEADING = config.theme.heading;
const agent = (state: Agent["state"]): Agent => ({ state, since: 0, tasks: null });

describe("nameColor", () => {
  test("Scenario: A state that colours names wins", () => {
    expect(states.waiting.colorName).toBe(true);
    expect(nameColor(agent("waiting"), states, HEADING)).toBe(states.waiting.color);
    expect(nameColor(agent("waiting"), states)).toBe(states.waiting.color);
    // Any state, once its style colours names.
    const idle = { ...states, idle: { ...states.idle, colorName: true, color: "#abcdef" } };
    expect(nameColor(agent("idle"), idle, HEADING)).toBe("#abcdef");
  });

  test("Scenario: Without such a state the fallback holds", () => {
    expect(states.idle.colorName).toBe(false);
    expect(nameColor(null, states, HEADING)).toBe(HEADING);
    expect(nameColor(agent("idle"), states, HEADING)).toBe(HEADING);
    // With no fallback, as for a session, there is no colour.
    expect(nameColor(null, states)).toBeUndefined();
    expect(nameColor(agent("idle"), states)).toBeUndefined();
  });
});
