import { describe, expect, test } from "bun:test";
import { main, type Place, type Ran, type Runners } from "./start.ts";

const ok = (stdout = ""): Ran => ({ exitCode: 0, stdout, stderr: "" });
const failed = (stderr: string): Ran => ({ exitCode: 1, stdout: "", stderr });

const ISSUES: Record<number, { title: string; parent: { number: number } | null }> = {
  7: { title: "Spice harvest quotas", parent: null },
  12: { title: "Count the harvesters on Arrakis", parent: { number: 7 } },
  13: { title: "An orphaned scene", parent: null },
};

/** Fake runners that record every call; `taken` names the tmux sessions that exist. */
function fakes(taken: string[] = []) {
  const calls = { gh: [] as string[][], tmux: [] as string[][], registry: [] as string[][] };
  const runners: Runners = {
    gh: async (args) => {
      calls.gh.push(args);
      const found = ISSUES[Number(args[2])];
      return found ? ok(JSON.stringify(found)) : failed("issue not found");
    },
    tmux: async (args) => {
      calls.tmux.push(args);
      if (args[0] === "has-session") {
        return taken.includes(args[2]!.replace(/^=/, "")) ? ok() : failed("can't find session");
      }
      return ok();
    },
    registry: async (args) => {
      calls.registry.push(args);
      const flag = (name: string) => args[args.indexOf(`--${name}`) + 1];
      return ok(
        JSON.stringify(
          { role: flag("role"), issue: Number(flag("issue")), scope: flag("scope"), name: flag("name"), sessionId: flag("session-id") },
          null,
          2,
        ) + "\n",
      );
    },
  };
  return { runners, calls };
}

const HERE: Place = {
  cwd: "/worktrees/sietch-tabr",
  env: { CLAUDE_CONFIG_DIR: "/secret/config", HOME: "/home/stilgar" },
};

async function start(runners: Runners, args: string[], place: Place = HERE) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(runners, args, { out: (l) => out.push(l), err: (l) => err.push(l) }, place);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

describe("a scene's session is registered under its chapter and started", () => {
  test("the entry is impl for the scene in its chapter's scope, and tmux runs /impl in the caller's folder", async () => {
    const { runners, calls } = fakes();
    const result = await start(runners, ["impl", "12", "--model", "opus"]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);

    expect(calls.registry).toHaveLength(1);
    const reg = calls.registry[0]!;
    expect(reg[0]).toBe("register");
    expect(flag(reg, "--scope")).toBe("chapter-7");
    expect(flag(reg, "--role")).toBe("impl");
    expect(flag(reg, "--issue")).toBe("12");
    expect(flag(reg, "--worktree")).toBe("/worktrees/sietch-tabr");
    const id = flag(reg, "--session-id")!;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const name = flag(reg, "--name")!;
    expect(name).toBe("impl-12-count-the-harvesters");

    const created = calls.tmux.find((c) => c[0] === "new-session")!;
    expect(flag(created, "-s")).toBe(name);
    expect(flag(created, "-c")).toBe("/worktrees/sietch-tabr");
    expect(created).toContain("CLAUDE_CONFIG_DIR=/secret/config");
    const line = created[created.length - 1]!;
    expect(line).toContain(`--session-id '${id}'`);
    expect(line).toContain(`--name '${name}'`);
    expect(line).toContain("--permission-mode auto");
    expect(line).toContain("'/impl 12'");
    expect(line).not.toContain("dangerously");

    expect(result.out).toContain(`"sessionId": "${id}"`);
    expect(result.out).not.toContain("/secret/config");
  });

  test("the entry is written before tmux starts the session", async () => {
    const order: string[] = [];
    const { runners } = fakes();
    const registry = runners.registry;
    const tmux = runners.tmux;
    runners.registry = async (a) => (order.push("register"), registry(a));
    runners.tmux = async (a) => (order.push(a[0]!), tmux(a));
    await start(runners, ["impl", "12", "--model", "opus"]);
    expect(order).toEqual(["has-session", "register", "new-session"]);
  });

  test("a plan, coord or retro session is scoped to its own issue, the chapter", async () => {
    for (const [skill, role] of [
      ["plan-chapter", "plan"],
      ["coord", "coord"],
      ["retro", "retro"],
    ] as const) {
      const { runners, calls } = fakes();
      const result = await start(runners, [skill, "7", "--model", "fable"]);
      expect(result.code).toBe(0);
      const reg = calls.registry[0]!;
      expect(flag(reg, "--scope")).toBe("chapter-7");
      expect(flag(reg, "--role")).toBe(role);
      expect(flag(reg, "--name")).toBe(`${role}-7-spice-harvest-quotas`);
      const created = calls.tmux.find((c) => c[0] === "new-session")!;
      expect(created[created.length - 1]).toContain(`'/${skill} 7'`);
    }
  });

  test("CLAUDE_CONFIG_DIR is passed only when set, and each --env NAME as well", async () => {
    const { runners, calls } = fakes();
    await start(runners, ["coord", "7", "--model", "opus", "--env", "HOME"], {
      cwd: "/worktrees/sietch-tabr",
      env: { HOME: "/home/stilgar" },
    });
    const created = calls.tmux.find((c) => c[0] === "new-session")!;
    expect(created.filter((a) => a.includes("="))).toEqual(["HOME=/home/stilgar"]);
  });

  test("an --env NAME that is not set is refused before anything is written", async () => {
    const { runners, calls } = fakes();
    const result = await start(runners, ["coord", "7", "--model", "opus", "--env", "SPICE"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("SPICE");
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux).toHaveLength(0);
  });

  test("--name and --cwd override the name and the folder", async () => {
    const { runners, calls } = fakes();
    await start(runners, ["coord", "7", "--model", "opus", "--name", "coord-7-quotas", "--cwd", "/worktrees/jacurutu"]);
    expect(flag(calls.registry[0]!, "--name")).toBe("coord-7-quotas");
    expect(flag(calls.registry[0]!, "--worktree")).toBe("/worktrees/jacurutu");
    const created = calls.tmux.find((c) => c[0] === "new-session")!;
    expect(flag(created, "-s")).toBe("coord-7-quotas");
    expect(flag(created, "-c")).toBe("/worktrees/jacurutu");
  });

  test("a scene without a parent chapter is refused before anything is written", async () => {
    const { runners, calls } = fakes();
    const result = await start(runners, ["impl", "13", "--model", "opus"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("#13");
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux).toHaveLength(0);
  });
});

describe("the model is required and passed on", () => {
  test("with --model opus the claude line names --model opus", async () => {
    const { runners, calls } = fakes();
    expect((await start(runners, ["impl", "12", "--model", "opus"])).code).toBe(0);
    const created = calls.tmux.find((c) => c[0] === "new-session")!;
    expect(created[created.length - 1]).toContain("--model 'opus'");
  });

  test("without a model it exits 1 naming --model, and nothing is registered or started", async () => {
    const { runners, calls } = fakes();
    const result = await start(runners, ["impl", "12"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("--model");
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux).toHaveLength(0);
    expect(calls.gh).toHaveLength(0);
  });
});

describe("a skill it does not know is refused before anything happens", () => {
  test("review-pr exits 1 naming the skills it knows", async () => {
    const { runners, calls } = fakes();
    const result = await start(runners, ["review-pr", "12", "--model", "opus"]);
    expect(result.code).toBe(1);
    for (const skill of ["impl", "plan-chapter", "coord", "retro"]) expect(result.err).toContain(skill);
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux).toHaveLength(0);
    expect(calls.gh).toHaveLength(0);
  });
});

describe("a name already taken is refused", () => {
  test("it exits 1 naming the session, and nothing is registered or started", async () => {
    const { runners, calls } = fakes(["impl-12-count-the-harvesters"]);
    const result = await start(runners, ["impl", "12", "--model", "opus"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("impl-12-count-the-harvesters");
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux.filter((c) => c[0] === "new-session")).toHaveLength(0);
  });

  test("tmux is asked for the exact name, not a prefix", async () => {
    const { runners, calls } = fakes();
    await start(runners, ["impl", "12", "--model", "opus"]);
    expect(calls.tmux[0]).toEqual(["has-session", "-t", "=impl-12-count-the-harvesters"]);
  });
});
