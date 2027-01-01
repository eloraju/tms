import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, type Place, type Ran, type Runners } from "./start.ts";

const ok = (stdout = ""): Ran => ({ exitCode: 0, stdout, stderr: "" });
const failed = (stderr: string): Ran => ({ exitCode: 1, stdout: "", stderr });

const labels = (name: string) => [{ name }];
const ISSUES: Record<number, { title: string; labels: { name: string }[]; parent: { number: number } | null }> = {
  7: { title: "Spice harvest quotas", labels: labels("chapter"), parent: { number: 3 } },
  12: { title: "Count the harvesters on Arrakis", labels: labels("scene"), parent: { number: 7 } },
  13: { title: "An orphaned scene", labels: labels("scene"), parent: null },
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

// Real folders, since start refuses a folder that does not exist.
const SIETCH = await realpath(await mkdtemp(join(tmpdir(), "start-sietch-tabr-")));
const JACURUTU = await realpath(await mkdtemp(join(tmpdir(), "start-jacurutu-")));
afterAll(async () => {
  await rm(SIETCH, { recursive: true, force: true });
  await rm(JACURUTU, { recursive: true, force: true });
});

const HERE: Place = {
  cwd: SIETCH,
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
    expect(flag(reg, "--worktree")).toBe(SIETCH);
    const id = flag(reg, "--session-id")!;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const name = flag(reg, "--name")!;
    expect(name).toBe("impl-12-count-the-harvesters");

    const created = calls.tmux.find((c) => c[0] === "new-session")!;
    expect(flag(created, "-s")).toBe(name);
    expect(flag(created, "-c")).toBe(SIETCH);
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

  test("a strategos, chapter-master or retro session is scoped to its own issue, the chapter", async () => {
    for (const [skill, role] of [
      ["strategos", "strategos"],
      ["chapter-master", "chapter-master"],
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
      expect(flag(created, "-s")).toBe(`${role}-7-spice-harvest-quotas`);
      expect(created[created.length - 1]).toContain(`'/${skill} 7'`);
    }
  });

  test("CLAUDE_CONFIG_DIR is passed only when set, and each --env NAME as well", async () => {
    const { runners, calls } = fakes();
    await start(runners, ["chapter-master", "7", "--model", "opus", "--env", "HOME"], {
      cwd: SIETCH,
      env: { HOME: "/home/stilgar" },
    });
    const created = calls.tmux.find((c) => c[0] === "new-session")!;
    expect(created.filter((a) => a.includes("="))).toEqual(["HOME=/home/stilgar"]);
  });

  test("an --env NAME that is not set is refused before anything is written", async () => {
    const { runners, calls } = fakes();
    const result = await start(runners, ["chapter-master", "7", "--model", "opus", "--env", "SPICE"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("SPICE");
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux).toHaveLength(0);
  });

  test("--name and --cwd override the name and the folder", async () => {
    const { runners, calls } = fakes();
    await start(runners, ["chapter-master", "7", "--model", "opus", "--name", "chapter-master-7-quotas", "--cwd", JACURUTU]);
    expect(flag(calls.registry[0]!, "--name")).toBe("chapter-master-7-quotas");
    expect(flag(calls.registry[0]!, "--worktree")).toBe(JACURUTU);
    const created = calls.tmux.find((c) => c[0] === "new-session")!;
    expect(flag(created, "-s")).toBe("chapter-master-7-quotas");
    expect(flag(created, "-c")).toBe(JACURUTU);
  });

  test("a --cwd that is not a folder is refused before anything is written", async () => {
    const { runners, calls } = fakes();
    const result = await start(runners, ["chapter-master", "7", "--model", "opus", "--cwd", join(SIETCH, "no-such-folder")]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("no-such-folder");
    expect(calls.gh).toHaveLength(0);
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux).toHaveLength(0);
  });

  test("an issue of the wrong kind is refused before anything is written", async () => {
    for (const args of [["impl", "7"], ["chapter-master", "12"]]) {
      const { runners, calls } = fakes();
      const result = await start(runners, [...args, "--model", "opus"]);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`#${args[1]} is not a`);
      expect(calls.registry).toHaveLength(0);
      expect(calls.tmux).toHaveLength(0);
    }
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
    for (const skill of ["impl", "strategos", "chapter-master", "retro"]) expect(result.err).toContain(skill);
    expect(calls.registry).toHaveLength(0);
    expect(calls.tmux).toHaveLength(0);
    expect(calls.gh).toHaveLength(0);
  });

  for (const [older, now] of [
    ["plan-chapter", "strategos"],
    ["coord", "chapter-master"],
  ] as const) {
    test(`the older command's name ${older} is refused like any other, naming ${now}`, async () => {
      const { runners, calls } = fakes();
      const result = await start(runners, [older, "7", "--model", "opus"]);
      expect(result.code).toBe(1);
      expect(result.err).toContain(`unknown skill "${older}"`);
      expect(result.err.match(/known: (.*)/)?.[1]?.split(", ")).toContain(now);
      expect(calls.registry).toHaveLength(0);
      expect(calls.tmux).toHaveLength(0);
      expect(calls.gh).toHaveLength(0);
    });
  }
});

// Chapter scenario "The sessions an arc starts carry the new names": the two
// commands the legate runs for one chapter, its planning and later its building.
describe("chapter: the sessions an arc starts carry the new names", () => {
  test("a chapter's planning starts a strategos and its building a chapter master, by those names", async () => {
    const { runners, calls } = fakes();
    expect((await start(runners, ["strategos", "7", "--model", "fable"])).code).toBe(0);
    expect((await start(runners, ["chapter-master", "7", "--model", "opus"])).code).toBe(0);

    const created = calls.tmux.filter((c) => c[0] === "new-session");
    expect(created.map((c) => flag(c, "-s"))).toEqual([
      "strategos-7-spice-harvest-quotas",
      "chapter-master-7-spice-harvest-quotas",
    ]);
    // The live session list shows the name claude itself is given.
    expect(created[0]!.at(-1)).toContain("--name 'strategos-7-spice-harvest-quotas'");
    expect(created[0]!.at(-1)).toContain("'/strategos 7'");
    expect(created[1]!.at(-1)).toContain("--name 'chapter-master-7-spice-harvest-quotas'");
    expect(created[1]!.at(-1)).toContain("'/chapter-master 7'");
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

// ---- end to end: the script itself, a private tmux server, stand-ins for claude and gh ----

const hasTmux = Bun.which("tmux") !== null;

describe.skipIf(!hasTmux)("one command starts a session", () => {
  test("a new tmux session exists with the environment passed on, and the registry holds it with a new id", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "start-e2e-")));
    const bin = join(root, "bin");
    const swarm = join(root, "swarm");
    const sockets = join(root, "tmux");
    const work = join(root, "sietch-tabr");
    for (const dir of [bin, swarm, sockets, work]) await mkdir(dir);
    // TMUX_TMPDIR without TMUX: tmux talks to a server of its own in `sockets`,
    // never to the developer's.
    const env: Record<string, string> = {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: process.env.HOME ?? root,
      TMUX_TMPDIR: sockets,
      CLAUDE_SWARM_DIR: swarm,
      CLAUDE_CONFIG_DIR: join(root, "config-of-the-caller"),
    };
    const tmux = (...args: string[]) =>
      Bun.spawnSync(["tmux", ...args], { env, stdout: "pipe", stderr: "pipe" });

    await writeFile(join(bin, "claude"), "#!/bin/sh\nexec sleep 30\n");
    await writeFile(
      join(bin, "gh"),
      `#!/bin/sh\necho '${JSON.stringify({ title: "Count the harvesters on Arrakis", labels: [{ name: "scene" }], parent: { number: 7 } })}'\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
    await chmod(join(bin, "gh"), 0o755);

    try {
      const proc = Bun.spawn(["bun", join(import.meta.dir, "start.ts"), "impl", "12", "--model", "opus"], {
        cwd: work,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect(stderr).toBe("");
      expect(exitCode).toBe(0);
      expect(stdout).not.toContain(env.CLAUDE_CONFIG_DIR);

      const name = "impl-12-count-the-harvesters";
      expect(tmux("has-session", "-t", `=${name}`).exitCode).toBe(0);
      const passed = tmux("show-environment", "-t", name, "CLAUDE_CONFIG_DIR");
      expect(passed.stdout.toString().trim()).toBe(`CLAUDE_CONFIG_DIR=${env.CLAUDE_CONFIG_DIR}`);

      const entry = JSON.parse(await readFile(join(swarm, "chapter-7", "impl-12.json"), "utf8"));
      expect(entry).toMatchObject({ role: "impl", issue: 12, scope: "chapter-7", name, worktree: work });
      expect(entry.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(JSON.parse(stdout).sessionId).toBe(entry.sessionId);
    } finally {
      tmux("kill-server");
      await rm(root, { recursive: true, force: true });
    }
  });
});
