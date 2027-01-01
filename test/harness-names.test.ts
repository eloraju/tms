// Each of the harness's sessions has one name, which is also its command. An
// older command still works, through a skill that only points at the new one.
// No other text of the harness calls a session by its older name (#106).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const CONVENTIONS = ".claude/harness/conventions.md";

/** The code of the harness that names a session, in what it writes or in a comment. */
const CODE = [
  ".claude/harness/scripts/start.ts",
  ".claude/harness/scripts/registry.ts",
  ".claude/skills/tms-harness/threads/shared.ts",
];

/** The skills that keep an older command working, by the command, and the skill each points at. */
const POINTING: Record<string, string> = {
  discover: "inquisitor",
  "plan-chapter": "strategos",
  coord: "chapter-master",
};

/** The words that were a session's name, and the name the session has now. */
const OLDER: {
  /** Matches the older name as the command, the role and the session. */
  pattern: RegExp;
  now: string;
  /** Lines that name the session by its older name. */
  matches: string[];
  /** Lines that only use the word for the work, or a longer word. */
  passes: string[];
}[] = [
  {
    pattern: /\bdiscover\b/i,
    now: "inquisitor",
    matches: ["nudge the discover session", "run `/discover`", "registry.ts peer --role discover", "# Discover"],
    passes: ["the arc's discovery", "Discovery rewrites the issue", "undiscovered"],
  },
  {
    pattern: /\bplan-chapter\b|\bplan sessions?\b|\bplanners?\b|`plan`|--role plan\b/i,
    now: "strategos",
    matches: [
      "nudge the plan session",
      "starts the plan sessions",
      "the planner sets the label",
      "their planners start",
      "run `/plan-chapter`",
      "start a `plan` session",
      "registry.ts peer --role plan",
    ],
    passes: ["the plan is complete", "plan summary", "being planned", "the planning of a chapter", "--role strategos"],
  },
  {
    pattern: /\bcoord\b|\bcoordinat/i,
    now: "chapter-master",
    matches: [
      "nudge coord",
      "Coord checks that it is there",
      "the coordinator",
      "their coordinators start",
      "# Coordinate a chapter",
      "a live `coord` session",
      "run `/coord`",
      "registry.ts peer --role coord",
    ],
    passes: ["nudge the chapter master", "--role chapter-master", "uncoordinated"],
  },
];

const skillPath = (skill: string) => `.claude/skills/${skill}/SKILL.md`;
const read = (path: string) => Bun.file(join(ROOT, path)).text();

/** Every tracked text that a session reads, and the code that writes or explains names, without the pointing skills. */
const harnessTexts = async () => {
  const tracked = await Bun.$`git ls-files -- ${":(glob).claude/**/*.md"} ${CODE}`.cwd(ROOT).quiet().text();
  const pointing = Object.keys(POINTING).map(skillPath);
  return tracked.split("\n").filter((path) => path !== "" && !pointing.includes(path));
};

/**
 * The lines of a text that call a session by its older name, as `file:line: text`.
 * A line of the conventions that also holds the new command is where they say
 * that the older command still works.
 */
const olderNames = (path: string, text: string, { pattern, now }: { pattern: RegExp; now: string }) =>
  text.split("\n").flatMap((line, i) => {
    if (!pattern.test(line)) return [];
    if (path === CONVENTIONS && line.includes(`/${now}`)) return [];
    return [`${path}:${i + 1}: ${line.trim()}`];
  });

/** The value of a field in a skill's frontmatter. */
const field = (text: string, name: string) => {
  const frontmatter = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
  return frontmatter.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1];
};

for (const now of Object.values(POINTING)) {
  describe(`Scenario: The ${now} skill registers the session as ${now}`, () => {
    test(`the name of /${now} is ${now}, and its register and end lines carry --role ${now}`, async () => {
      const text = await read(skillPath(now));
      expect(field(text, "name")).toBe(now);
      for (const verb of ["register", "end"]) {
        const lines = text.split("\n").filter((line) => line.includes(`registry.ts ${verb} `));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(new RegExp(`--role ${now}( |$)`));
      }
    });
  });
}

for (const [older, now] of Object.entries(POINTING)) {
  describe(`Scenario: The older command points at the ${now} skill`, () => {
    test(`/${older} names the text of /${now}, passes on what was typed and holds no step of its own`, async () => {
      const text = await read(skillPath(older));
      const hint = field(await read(skillPath(now)), "argument-hint");
      expect(field(text, "name")).toBe(older);
      expect(hint).toBeString();
      expect(field(text, "argument-hint")).toBe(hint);
      expect(text).toContain(`Read \`${skillPath(now)}\` and follow it`);
      // Claude Code fills in every placeholder in the text, also one meant as
      // a label, so each stands only where its value is passed on.
      for (const placeholder of ["$ARGUMENTS", "${CLAUDE_SESSION_ID}"]) {
        expect(text).toContain(`, read: ${placeholder}\n`);
        expect(text.split(placeholder)).toHaveLength(2);
      }
      expect(text).not.toMatch(/^#+ /m);
      expect(text).not.toContain("```");
    });
  });
}

describe("Scenario: A harness text that names the session by its older name fails the check", () => {
  test("the scan reads the skills, the agents, the conventions, the templates and the code that names a session", async () => {
    const texts = await harnessTexts();
    for (const path of [
      ...Object.values(POINTING).map(skillPath),
      ".claude/agents/scout.md",
      CONVENTIONS,
      ".claude/harness/templates/question.md",
      ...CODE,
    ]) {
      expect(texts).toContain(path);
    }
    for (const older of Object.keys(POINTING)) expect(texts).not.toContain(skillPath(older));
  });

  for (const older of OLDER) {
    test(`no harness text matches ${older.pattern}: the session is the ${older.now}`, async () => {
      const found = [];
      for (const path of await harnessTexts()) found.push(...olderNames(path, await read(path), older));
      expect(found).toEqual([]);
    });

    test(`${older.pattern} matches the older name and leaves the words for the work alone`, () => {
      const path = skillPath("legate");
      for (const line of older.matches) {
        expect(olderNames(path, `first\n${line}`, older)).toEqual([`${path}:2: ${line}`]);
      }
      for (const line of older.passes) expect(olderNames(path, line, older)).toEqual([]);
    });

    test(`only a line of the conventions that also holds /${older.now} may say ${older.pattern}`, () => {
      const [sample] = older.matches;
      const both = `${sample}, now \`/${older.now}\``;
      expect(olderNames(CONVENTIONS, both, older)).toEqual([]);
      expect(olderNames(CONVENTIONS, sample!, older)).toHaveLength(1);
      expect(olderNames(skillPath("legate"), both, older)).toHaveLength(1);
    });
  }
});
