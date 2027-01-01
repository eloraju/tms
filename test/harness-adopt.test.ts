// The harness's stage skills adopt their own session (#79). No test can start Claude, so the script a
// skill runs is spawned the way the skill runs it, with a `tms` that is this checkout and a `gh` that
// answers from canned JSON; and the skills' text is checked to run it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cli, ENTRY, hasTmux, isolatedEnv, picker, showsContextsView, startServer, unfoldAll, type Picker } from "./helpers/e2e";

const ROOT = resolve(import.meta.dir, "..");
const ADOPT = join(ROOT, ".claude", "harness", "scripts", "adopt.ts");

const server = startServer("tms-harness-adopt");
const opened: Picker[] = [];
afterAll(() => {
  for (const p of opened) p.close();
  server.kill();
});

const ref = (number: number, title: string) => ({ number, state: "OPEN", title });
const issue = (number: number, title: string, label: string, parent: ReturnType<typeof ref> | null) => ({
  number,
  title,
  body: "",
  state: "OPEN",
  labels: [{ name: label }],
  parent,
  blockedBy: { nodes: [] },
  blocking: { nodes: [] },
  subIssues: { nodes: [] },
});
const ISSUES = [
  issue(5, "Hold the desert", "saga", null),
  issue(12, "Spice quotas for Arrakis", "arc", ref(5, "Hold the desert")),
  issue(31, "Count the harvesters", "chapter", ref(12, "Spice quotas for Arrakis")),
  issue(34, "Weigh the spice", "scene", ref(31, "Count the harvesters")),
];

/**
 * A folder for the front of PATH, holding a `tms` that runs this checkout and a `gh` that answers
 * `repo view` and `issue view` from JSON files. Both log their arguments, one call per line.
 */
function fakeBin(): { dir: string; calls: (tool: "gh" | "tms") => string[] } {
  const dir = mkdtempSync(join(server.dir, "bin-"));
  writeFileSync(join(dir, "repo.json"), JSON.stringify({ name: "arrakis" }));
  for (const i of ISSUES) writeFileSync(join(dir, `issue-${i.number}.json`), JSON.stringify(i));
  const script = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "$*" >> '${dir}/${name}.log'\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  script("tms", `exec '${process.execPath}' '${ENTRY}' "$@"`);
  script(
    "gh",
    [
      `case "$1 $2" in`,
      `  "repo view") cat '${dir}/repo.json' ;;`,
      `  "issue view") cat '${dir}/issue-'"$3"'.json' 2>/dev/null || { echo "no issue $3" >&2; exit 1; } ;;`,
      `  *) echo "unexpected gh $*" >&2; exit 1 ;;`,
      `esac`,
    ].join("\n"),
  );
  const calls = (tool: "gh" | "tms") => {
    const log = join(dir, `${tool}.log`);
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  return { dir, calls };
}

/**
 * Spawns the adopt script as a skill does, from inside `session` unless `tmux` is false, with
 * `before` ahead of the issue number (`title`) and `after` behind it (its text).
 */
async function adopt(
  tms: ReturnType<typeof cli>,
  bin: string,
  issueNumber: number,
  options: { session?: string; tmux?: boolean; before?: string[]; after?: string[] } = {},
) {
  const inside = options.tmux ?? true;
  const pane =
    inside && options.session
      ? server.tmux("display-message", "-p", "-t", `=${options.session}:`, "#{pane_id}")
      : "";
  const proc = Bun.spawn(["bun", ADOPT, ...(options.before ?? []), String(issueNumber), ...(options.after ?? [])], {
    cwd: ROOT,
    env: {
      ...isolatedEnv(mkdtempSync(join(server.dir, "env-"))),
      TMUX: inside ? `${server.socket()},0,0` : "",
      TMUX_PANE: pane,
      XDG_STATE_HOME: tms.stateHome,
      TMS_CONFIG_PATH: tms.configPath,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

describe.skipIf(!hasTmux)("Scenario: A stage skill adopts its own session", () => {
  const tms = cli(server);
  const bin = fakeBin();

  beforeAll(() => {
    // Agent panes run something other than a shell; "giedi" stays in no context.
    for (const name of ["impl-weigh", "giedi"]) server.tmux("new-session", "-d", "-s", name, "cat");
  });

  test("the session sits under headings for the repository, the arc and the chapter", async () => {
    // Given no contexts exist
    expect(existsSync(join(tms.stateHome, "tms", "tms.db"))).toBe(false);

    // When the implementation stage skill starts for scene #34, in session impl-weigh
    const ran = await adopt(tms, bin.dir, 34, { session: "impl-weigh" });
    expect(ran).toMatchObject({ stderr: "", exitCode: 0 });
    expect(bin.calls("tms")).toEqual(["context adopt arrakis / #12 / #31", "context list --json"]);

    // And I open the picker
    const p = picker(tms, server, { session: "giedi", width: 160 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    // Opened from a session in no context, so every heading is folded: unfolded by key.
    expect(await p.shows("giedi")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("impl-weigh")).toBe(true);

    // Then the session sits under arrakis, #12 and #31, each indented under the one before
    const rows = p
      .screen()
      .split("\n")
      .map((line) => (line.split("│")[1] ?? "").slice(1).replace(/\s{2,}[!·].*$/, "").trimEnd())
      .filter((row) => row.trim() !== "" && !row.includes("─"));
    const at = (row: string) => rows.indexOf(row);
    expect(at("▾ arrakis")).toBe(0);
    expect(at("  ▾ #12")).toBe(1);
    expect(at("    ▾ #31")).toBe(2);
    expect(rows[3]?.trim()).toBe("impl-weigh");
    expect(rows[3]!.indexOf("impl-weigh")).toBeGreaterThan(rows[2]!.indexOf("#31"));
  });
});

describe.skipIf(!hasTmux)("Scenario: The stages of one chapter land together", () => {
  const tms = cli(server);
  const bin = fakeBin();

  beforeAll(() => {
    for (const name of ["plan-count", "impl-weigh-too", "sardaukar"]) {
      server.tmux("new-session", "-d", "-s", name, "cat");
    }
  });

  test("the plan stage's session and the implementation stage's session sit under one chapter heading", async () => {
    // Given the plan stage for chapter #31 ran in plan-count
    const planned = await adopt(tms, bin.dir, 31, { session: "plan-count" });
    expect(planned).toMatchObject({ stderr: "", exitCode: 0 });

    // When the implementation stage for scene #34 of the same chapter starts in impl-weigh-too
    const implemented = await adopt(tms, bin.dir, 34, { session: "impl-weigh-too" });
    expect(implemented).toMatchObject({ stderr: "", exitCode: 0 });
    expect(bin.calls("tms").filter((call) => call.startsWith("context adopt"))).toEqual([
      "context adopt arrakis / #12 / #31",
      "context adopt arrakis / #12 / #31",
    ]);

    // And I open the picker
    const p = picker(tms, server, { session: "sardaukar", width: 160 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    // Opened from a session in no context, so every heading is folded: unfolded by key.
    expect(await p.shows("sardaukar")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("impl-weigh-too")).toBe(true);

    // Then both sessions sit under the one #31 heading, below #12 and arrakis
    const rows = p
      .screen()
      .split("\n")
      .map((line) => (line.split("│")[1] ?? "").slice(1).replace(/\s{2,}[!·].*$/, "").trimEnd())
      .filter((row) => row.trim() !== "" && !row.includes("─"));
    expect(rows.slice(0, 3)).toEqual(["▾ arrakis", "  ▾ #12", "    ▾ #31"]);
    expect(rows.filter((row) => row.includes("#31"))).toHaveLength(1);
    expect(rows.slice(3, 5).map((row) => row.trim()).sort()).toEqual(["impl-weigh-too", "plan-count"]);
    for (const row of rows.slice(3, 5)) expect(row.search(/\S/)).toBeGreaterThan(rows[2]!.indexOf("#31"));
  });
});

describe.skipIf(!hasTmux)("the session gives a title to the heading it was adopted under", () => {
  const tms = cli(server);
  const bin = fakeBin();

  beforeAll(() => {
    for (const name of ["impl-title", "harkonnen"]) server.tmux("new-session", "-d", "-s", name, "cat");
  });

  test("after the adopt and a title, the picker shows the chapter as `<the text> · #31`", async () => {
    // The adopt asks for the arc and the chapter, since neither has a title yet.
    const adopted = await adopt(tms, bin.dir, 34, { session: "impl-title" });
    expect(adopted.exitCode).toBe(0);
    expect(adopted.stdout).toContain("#12 Spice quotas for Arrakis");
    expect(adopted.stdout).toContain("#31 Count the harvesters");
    expect(adopted.stdout).toContain(`adopt.ts title 31 "<text>"`);

    const titled = await adopt(tms, bin.dir, 31, {
      session: "impl-title",
      before: ["title"],
      after: ["Harvester count"],
    });
    expect(titled).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    expect(bin.calls("tms").at(-1)).toBe("context title arrakis / #12 / #31 Harvester count");

    // A text longer than 30 characters is refused, and tms is not asked.
    const asked = bin.calls("tms").length;
    const long = await adopt(tms, bin.dir, 31, {
      session: "impl-title",
      before: ["title"],
      after: ["Count every harvester on Arrakis"],
    });
    expect(long).toEqual({
      stdout: "",
      stderr: "adopt.ts title: a title is 1 to 30 characters; this one is 32.\n",
      exitCode: 1,
    });
    expect(bin.calls("tms")).toHaveLength(asked);

    // The second session to arrive finds it has a title, and keeps it.
    const again = await adopt(tms, bin.dir, 31, {
      session: "impl-title",
      before: ["title"],
      after: ["Count the crawlers"],
    });
    expect(again).toEqual({ stdout: "#31 keeps its title: Harvester count\n", stderr: "", exitCode: 0 });

    const p = picker(tms, server, { session: "harkonnen", width: 160 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    // Opened from a session in no context, so every heading is folded: unfolded by key.
    expect(await p.shows("harkonnen")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("Harvester count · #31")).toBe(true);
    expect(p.screen()).not.toContain("Count the crawlers");
  });
});

describe.skipIf(!hasTmux)("Scenario: A session that works on the whole arc sits at the arc", () => {
  const tms = cli(server);
  const bin = fakeBin();

  beforeAll(() => {
    for (const name of ["discover-quotas", "plan-harvest", "fremen"]) {
      server.tmux("new-session", "-d", "-s", name, "cat");
    }
  });

  test("the inquisitor sits under the arc's heading, beside the heading of its chapter", async () => {
    // When the inquisitor stage skill runs for arc #12 in discover-quotas
    const discovered = await adopt(tms, bin.dir, 12, { session: "discover-quotas" });
    expect(discovered).toMatchObject({ stderr: "", exitCode: 0 });
    // and a stage runs for chapter #31 of that arc in plan-harvest
    const planned = await adopt(tms, bin.dir, 31, { session: "plan-harvest" });
    expect(planned).toMatchObject({ stderr: "", exitCode: 0 });
    expect(bin.calls("tms").filter((call) => call.startsWith("context adopt"))).toEqual([
      "context adopt arrakis / #12",
      "context adopt arrakis / #12 / #31",
    ]);

    // And I open the picker
    const p = picker(tms, server, { session: "fremen", width: 160 });
    opened.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    // Opened from a session in no context, so every heading is folded: unfolded by key.
    expect(await p.shows("fremen")).toBe(true);
    await unfoldAll(p);
    expect(await p.shows("plan-harvest")).toBe(true);

    // Then discover-quotas sits under #12, at the same level as the #31 heading
    const rows = p
      .screen()
      .split("\n")
      .map((line) => (line.split("│")[1] ?? "").slice(1).replace(/\s{2,}[!·].*$/, "").trimEnd())
      .filter((row) => row.trim() !== "" && !row.includes("─"));
    expect(rows.slice(0, 2)).toEqual(["▾ arrakis", "  ▾ #12"]);
    // A row's level is the column its name starts in, after any fold marker.
    const level = (name: string) => {
      const row = rows.find((r) => r.replace(/^\s*[▾▸] /, "").trim() === name);
      expect(row).toBeDefined();
      return row!.indexOf(name);
    };
    expect(level("discover-quotas")).toBe(level("#31"));
    expect(level("discover-quotas")).toBeGreaterThan(level("#12"));
    // and plan-harvest sits under #31, one level deeper
    expect(level("plan-harvest")).toBeGreaterThan(level("#31"));
  });
});

describe.skipIf(!hasTmux)("Scenario: A stage skill still works without tms", () => {
  const tms = cli(server);
  const bin = fakeBin();

  test("outside tmux the script prints nothing, exits 0 and creates no store", async () => {
    const ran = await adopt(tms, bin.dir, 34, { tmux: false });
    expect(ran).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    expect(bin.calls("gh")).toEqual([]);
    expect(bin.calls("tms")).toEqual([]);
    expect(existsSync(join(tms.stateHome, "tms"))).toBe(false);
  });
});

/** The text of a stage skill. */
const skillText = (skill: string) => Bun.file(join(ROOT, ".claude", "skills", skill, "SKILL.md")).text();

/** The part of `text` under the heading `## <title>`, up to the next `## ` heading. */
const section = (text: string, title: string) => {
  const heading = `\n## ${title}\n`;
  const at = text.indexOf(heading);
  if (at < 0) return "";
  const body = text.slice(at + heading.length);
  const end = body.search(/^## /m);
  return end < 0 ? body : body.slice(0, end);
};

/** What each stage skill runs the adopt script from: its start step, or retro's opening part. */
const START: Record<string, (text: string) => string> = {
  impl: (text) => section(text, "1. Start"),
  strategos: (text) => section(text, "1. Start"),
  "chapter-master": (text) => section(text, "1. Start"),
  retro: (text) => {
    const first = text.search(/^## 1\./m);
    return first < 0 ? "" : text.slice(0, first);
  },
  land: (text) => section(text, "1. Check what merged"),
};
const ADOPT_LINE = "bun .claude/harness/scripts/adopt.ts $ARGUMENTS";

describe("Scenario: Every chapter stage names the adopt script", () => {
  for (const [skill, startOf] of Object.entries(START)) {
    test(`${skill} runs it with its own issue number, and points to "Adopting your session"`, async () => {
      const start = startOf(await skillText(skill));
      expect(start).toContain(ADOPT_LINE);
      expect(start).toContain('"Adopting your session"');
    });
  }

  for (const skill of ["strategos", "chapter-master", "retro"]) {
    test(`${skill} runs it after it registers`, async () => {
      const start = START[skill]!(await skillText(skill));
      const register = start.lastIndexOf("registry.ts register");
      expect(register).toBeGreaterThan(-1);
      expect(start.indexOf(ADOPT_LINE)).toBeGreaterThan(register);
    });
  }

  test("retro runs it in a block of its own, whether or not it had to register", async () => {
    const start = START.retro!(await skillText("retro"));
    const between = start.slice(start.lastIndexOf("registry.ts register"), start.indexOf(ADOPT_LINE));
    expect(between).toContain("```\n");
    expect(start).toContain(`\`\`\`sh\n${ADOPT_LINE}\n\`\`\``);
  });

  test("land runs it at the top of its first step, before anything else", async () => {
    const start = START.land!(await skillText("land"));
    expect(start.indexOf("```sh")).toBeGreaterThan(-1);
    expect(start.indexOf(`\`\`\`sh\n${ADOPT_LINE}\n`)).toBe(start.indexOf("```sh"));
  });
});

describe("Scenario: The chapter master in the main checkout adopts nothing", () => {
  test("the adopt line comes after the branch that stops in the main checkout", async () => {
    const start = START["chapter-master"]!(await skillText("chapter-master"));
    const stops = start.indexOf("Then stop.");
    expect(stops).toBeGreaterThan(-1);
    expect(start.indexOf(ADOPT_LINE)).toBeGreaterThan(stops);
    expect(start.indexOf(ADOPT_LINE)).toBe(start.lastIndexOf(ADOPT_LINE));
  });
});

describe("Scenario: The inquisitor skill names the adopt script", () => {
  const INQUISITOR_ADOPT = "bun .claude/harness/scripts/adopt.ts <n>";

  test("it runs it right after it registers, with the number of the issue it created", async () => {
    const step = section(await skillText("inquisitor"), "3. Write the issue");
    const register = step.indexOf("registry.ts register");
    expect(register).toBeGreaterThan(-1);
    const adopt = step.indexOf(INQUISITOR_ADOPT);
    expect(adopt).toBeGreaterThan(register);
    // In the same block as the register line: nothing ends a block between them.
    expect(step.slice(register, adopt)).not.toContain("```\n");
    expect(step).toContain('"Adopting your session"');
  });

  test("it runs it where it starts on an existing issue, beside the first read of the number", async () => {
    const step = section(await skillText("inquisitor"), "1. Spar");
    const read = step.indexOf("bun .claude/harness/scripts/chain.ts <n> --comments");
    expect(read).toBeGreaterThan(-1);
    const adopt = step.indexOf(INQUISITOR_ADOPT);
    expect(adopt).toBeGreaterThan(read);
    // The next instruction after the read, not somewhere later in the step.
    expect(step.slice(read, adopt).split("\n- ")).toHaveLength(1);
    expect(step).toContain('"Adopting your session"');
  });
});
