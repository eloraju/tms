import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { openStore } from "../src/store";
import { readRemembered, remember } from "../src/store/picker";
import { cli, type Cli, hasTmux, picker, showsContextsView, startServer, unfoldAll, until, type Picker } from "./helpers/e2e";

/** The rows on screen, the cursor marker kept: no status column, no trailing space. */
const shown = (p: Picker) =>
  p
    .screen()
    .split("\n")
    .slice(1)
    .map((line) => line.split("│")[1] ?? "")
    .filter((line) => line.trim() !== "" && !line.includes("─"))
    .map((row) => row.replace(/\s{2,}[!·✓⋯].*$/, "").trimEnd());
/** The row the cursor is on, trimmed, without its marker; empty when no row has it. */
const cursorRow = (p: Picker) => shown(p).find((row) => row.startsWith("▌"))?.slice(1).trim() ?? "";
const cursorOn = (p: Picker, label: string, ms?: number) => until(() => cursorRow(p) === label, ms);
/** A heading's text as drawn, found by how it starts; empty when no heading starts so. */
const heading = (p: Picker, starts: string) =>
  shown(p)
    .map((row) => row.slice(1).trim())
    .find((row) => row.startsWith(`▾ ${starts}`) || row.startsWith(`▸ ${starts}`)) ?? "";
/** The picker's last line. */
const footer = (p: Picker) => p.screen().trimEnd().split("\n").at(-1) ?? "";

const ARRAKIS = "Atreides / Arrakis";
const CHOICE = " rename Arrakis: (k)ey/(t)itle · esc cancel";

describe.skipIf(!hasTmux)("r on a heading edits its context", () => {
  const server = startServer("tms-picker-edit-context");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", ARRAKIS],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  /** The picker, from "scratch" in no context, in the contexts view with every heading unfolded. */
  const open = async () => {
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch (current)", 5000)).toBe(true);
    await unfoldAll(p);
    return p;
  };
  /** Opens and closes the key overview: once it has closed, every key pressed before it has been read. */
  const settle = async (p: Picker) => {
    p.press("?");
    expect(await p.shows("┌─ keys ")).toBe(true);
    p.press("?");
    expect(await until(() => !p.screen().includes("┌─ keys "))).toBe(true);
  };
  /** Moves the cursor down to the row `label`, from the first row. */
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };
  const setTitle = async (title: string) => expect((await tms("context", "title", ARRAKIS, title)).exitCode).toBe(0);
  const list = async () => (await tms("context", "list")).stdout;
  /** The store's recorded time of the context "Arrakis". */
  const recordedAt = () => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return db.query<{ at: number }, []>("SELECT recorded_at AS at FROM contexts WHERE context_key = 'Arrakis'").get()!.at;
    } finally {
      db.close();
    }
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: r on a heading asks, and r on a session does not", async () => {
    await setTitle("");
    const p = await open();
    await goTo(p, "▾ Arrakis");
    const rows = shown(p);

    p.press("r");
    expect(await until(() => footer(p) === CHOICE)).toBe(true);
    // No other key answers the choice, and none of them moves the cursor.
    p.press("x", "j");
    await Bun.sleep(300);
    expect(footer(p)).toBe(CHOICE);
    expect(shown(p)).toEqual(rows);
    // The keys were read by the choice: esc leaves it, and nothing they are bound to has happened.
    p.press("Escape");
    expect(await p.shows("r rename")).toBe(true);
    await settle(p);
    expect(shown(p)).toEqual(rows);

    // On a session, the prompt for the session's name.
    await goTo(p, "impl-quotas");
    p.press("r");
    expect(await until(() => footer(p).startsWith(" rename impl-quotas → impl-quotas"))).toBe(true);
    expect(footer(p)).toContain("enter save · esc cancel");
  }, 30_000);

  test("Scenario: The title prompt is filled in, and a text that is not a title keeps it open", async () => {
    await setTitle("Spice quotas");
    const p = await open();
    await goTo(p, "▾ Spice quotas · Arrakis");

    p.press("r", "t");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → Spice quotas"))).toBe(true);
    expect(footer(p)).toContain("enter save · esc cancel");

    // A control character, pasted: a tab. Typed, it would be a key and not text.
    const filledIn = footer(p);
    p.paste("\t");
    // A paste is read apart from the keys: enter only once it is in the prompt.
    expect(await until(() => footer(p) !== filledIn)).toBe(true);
    p.press("Enter");
    expect(await p.shows("   invalid title")).toBe(true);
    // The prompt is still open, with the line in place of the hint.
    expect(footer(p)).toStartWith(" title of Atreides / Arrakis → Spice quotas");
    expect(footer(p)).toContain("invalid title: it must be one line");
    expect(footer(p)).not.toContain("enter save");
    expect(await list()).toContain("Arrakis — Spice quotas\n");

    // An edit takes the line away, and the prompt still takes keys.
    p.press("BSpace");
    expect(await until(() => footer(p).includes("enter save · esc cancel"))).toBe(true);
  }, 30_000);

  test("Scenario: esc in the title prompt, and an unchanged title, change nothing", async () => {
    await setTitle("Spice quotas");
    const at = recordedAt();
    const p = await open();
    await goTo(p, "▾ Spice quotas · Arrakis");
    const rows = shown(p);
    const navigation = footer(p);

    p.press("r", "t", "x", "y");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → Spice quotasxy"))).toBe(true);
    p.press("Escape");
    expect(await until(() => footer(p) === navigation)).toBe(true);
    expect(shown(p)).toEqual(rows);
    expect(await list()).toContain("Arrakis — Spice quotas\n");

    // The title it has, confirmed: nothing is recorded as use of the context.
    p.press("r", "t");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → Spice quotas "))).toBe(true);
    p.press("Enter");
    expect(await until(() => footer(p) === navigation)).toBe(true);
    await settle(p);
    expect(shown(p)).toEqual(rows);
    expect(recordedAt()).toBe(at);
  }, 30_000);

  test("Scenario: I give a context a title, and take it away", async () => {
    await setTitle("");
    const p = await open();
    // By context key, "Arrakis" is before "Caladan".
    expect(shown(p).map((row) => row.slice(1).trim()).filter((row) => row.startsWith("▾ "))).toEqual([
      "▾ Atreides",
      "▾ Arrakis",
      "▾ Caladan",
      "▾ Harkonnen",
    ]);
    await goTo(p, "▾ Arrakis");

    p.press("r", "t");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → "))).toBe(true);
    for (const key of "Spice quotas") p.press(key === " " ? "Space" : key);
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → Spice quotas "))).toBe(true);
    p.press("Enter");
    // The title leads, with the context key after it. By its title the heading is after "Caladan" now,
    // and the cursor is on it there.
    expect(await cursorOn(p, "▾ Spice quotas · Arrakis")).toBe(true);
    expect(shown(p).map((row) => row.slice(1).trim()).filter((row) => row.startsWith("▾ "))).toEqual([
      "▾ Atreides",
      "▾ Caladan",
      "▾ Spice quotas · Arrakis",
      "▾ Harkonnen",
    ]);
    expect(footer(p)).toContain("r rename");
    expect(await list()).toContain("Arrakis — Spice quotas\n");

    // Emptied and confirmed: the title is removed.
    p.press("r", "t");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → Spice quotas "))).toBe(true);
    p.press("C-u", "Enter");
    expect(await cursorOn(p, "▾ Arrakis")).toBe(true);
    expect(heading(p, "Spice quotas")).toBe("");
    expect(shown(p).map((row) => row.slice(1).trim()).filter((row) => row.startsWith("▾ "))).toEqual([
      "▾ Atreides",
      "▾ Arrakis",
      "▾ Caladan",
      "▾ Harkonnen",
    ]);
    expect(await list()).not.toContain("Spice quotas");
  }, 30_000);

  test("Scenario: I cancel a rename", async () => {
    await setTitle("Spice quotas");
    const p = await open();
    await goTo(p, "▾ Spice quotas · Arrakis");
    const screen = p.screen();
    const before = await list();

    p.press("r");
    expect(await until(() => footer(p) === CHOICE)).toBe(true);
    p.press("Escape");
    expect(await until(() => p.screen() === screen)).toBe(true);
    expect(await list()).toBe(before);
  }, 30_000);

  test("a context that is gone when enter is pressed closes the prompt with the reason, and the view is read again", async () => {
    await setTitle("");
    const p = await open();
    await goTo(p, "▾ Arrakis");
    p.press("r", "t", "x");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Arrakis → x "))).toBe(true);
    // Changed outside the picker while the prompt is open.
    expect((await tms("context", "rename", ARRAKIS, "Dune")).exitCode).toBe(0);
    try {
      p.press("Enter");
      expect(await until(() => footer(p) === ' no context "Atreides / Arrakis"')).toBe(true);
      // Under its new context key the heading is another row, folded as a new one is.
      expect(heading(p, "Dune")).toBe("▸ Dune (1)");
      expect(heading(p, "Arrakis")).toBe("");
      expect(await list()).not.toContain("— x");
    } finally {
      expect((await tms("context", "rename", "Atreides / Dune", "Arrakis")).exitCode).toBe(0);
    }
  }, 30_000);
});

describe.skipIf(!hasTmux)("k at the choice edits the context key of the heading", () => {
  const server = startServer("tms-picker-edit-context-key");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", ARRAKIS],
    ["sietch-ops", `${ARRAKIS} / Sietch`],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  const inStore = <T>(use: (db: ReturnType<typeof openStore>) => T): T => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  /** The scope the store remembers. */
  const rememberedScope = () => inStore((db) => readRemembered(db).scope);
  /** The title of the session pane, from its top border; empty when it has none. */
  const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
  const labels = (p: Picker) => shown(p).map((row) => row.slice(1).trim());
  const list = async () => (await tms("context", "list")).stdout;

  /** "Arrakis" back under its own context key, whatever a test renamed it to. */
  const reset = async () => {
    if ((await list()).includes("  Dune\n")) {
      expect((await tms("context", "rename", "Atreides / Dune", "Arrakis")).exitCode).toBe(0);
    }
  };
  /** The picker, from "scratch" in no context, in the contexts view narrowed to `scope`. */
  const open = async (scope: string[]) => {
    inStore((db) => remember(db, { scope }));
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => title(p) === scope.join(" / "), 5000)).toBe(true);
    return p;
  };
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };
  const type = (p: Picker, text: string) => {
    for (const key of text) p.press(key === " " ? "Space" : key);
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: I change a context key from its heading", async () => {
    await reset();
    const p = await open([]);
    await unfoldAll(p);
    await goTo(p, "▾ Arrakis");
    const before = labels(p);

    p.press("r");
    expect(await until(() => footer(p) === CHOICE)).toBe(true);
    p.press("k");
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Arrakis "))).toBe(true);
    expect(footer(p)).toContain("enter save · esc cancel");
    p.press("C-u");
    type(p, "Dune");
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Dune "))).toBe(true);
    p.press("Enter");

    // Sorted after "Caladan" now, with its session and the context inside it under it, unfolded as before.
    expect(await cursorOn(p, "▾ Dune")).toBe(true);
    const after = labels(p);
    const at = after.indexOf("▾ Dune");
    expect(after.slice(at, at + 4)).toEqual(before.slice(before.indexOf("▾ Arrakis")).slice(0, 4).map((label) => (label === "▾ Arrakis" ? "▾ Dune" : label)));
    expect(after.slice(at + 1, at + 4).sort()).toEqual(["impl-quotas", "sietch-ops", "▾ Sietch"]);
    expect(after.indexOf("▾ Caladan")).toBeLessThan(at);
    expect(heading(p, "Arrakis")).toBe("");
    expect(await list()).toContain("Atreides\n  Caladan\n    - caladan-docs\n  Dune\n");
    expect(await list()).not.toContain("Arrakis");
  }, 30_000);

  test("Scenario: A text that cannot be the context key keeps the prompt open", async () => {
    await reset();
    const before = await list();
    const p = await open([]);
    await unfoldAll(p);
    await goTo(p, "▾ Arrakis");
    p.press("r", "k");
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Arrakis "))).toBe(true);

    // Emptied: enter does nothing, and there is no line.
    p.press("C-u", "Enter");
    await Bun.sleep(300);
    expect(footer(p)).toBe(" context key of Atreides / Arrakis →     enter save · esc cancel");

    // The line is there as it is typed, before enter, and enter leaves it there.
    type(p, "A / B");
    expect(await until(() => footer(p).startsWith(' context key of Atreides / Arrakis → A / B    invalid context key "A / B"'))).toBe(true);
    expect(footer(p)).not.toContain("enter save");
    p.press("Enter");
    await Bun.sleep(300);
    expect(footer(p).startsWith(' context key of Atreides / Arrakis → A / B    invalid context key "A / B"')).toBe(true);

    p.press("C-u");
    type(p, "Caladan");
    expect(await until(() => footer(p) === ' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists')).toBe(true);
    p.press("Enter");
    await Bun.sleep(300);
    expect(footer(p)).toBe(' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists');

    p.press("Escape");
    expect(await until(() => footer(p).includes("r rename"))).toBe(true);
    expect(await cursorOn(p, "▾ Arrakis")).toBe(true);
    expect(await list()).toBe(before);
  }, 30_000);

  test("Scenario: A scope at the renamed context follows it, on screen and in the store", async () => {
    await reset();
    const p = await open(["Atreides", "Arrakis"]);
    // Nothing inside the scope matches, so the matches come from all contexts: the heading itself.
    p.press("/");
    type(p, "Arrakis");
    p.press("Escape");
    expect(await p.shows("/Arrakis · esc clears")).toBe(true);
    await goTo(p, "▾ Arrakis");

    p.press("r", "k", "C-u");
    type(p, "Dune");
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Dune "))).toBe(true);
    p.press("Enter");
    expect(await until(() => !footer(p).startsWith(" context key"))).toBe(true);

    // The query is cleared, and the view is the renamed context.
    expect(await until(() => title(p) === "Atreides / Dune")).toBe(true);
    expect(await until(() => labels(p).includes("impl-quotas"))).toBe(true);
    expect(await until(() => rememberedScope().join(" / ") === "Atreides / Dune")).toBe(true);
  }, 30_000);

  test("Scenario: The scope on screen follows a rename", async () => {
    await reset();
    const p = await open(["Atreides", "Arrakis"]);
    // Widened, the cursor is on the heading of the context just left.
    p.press("H");
    expect(await until(() => title(p) === "Atreides")).toBe(true);
    expect(await cursorOn(p, heading(p, "Arrakis"))).toBe(true);

    p.press("r", "k", "C-u");
    type(p, "Dune");
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Dune "))).toBe(true);
    p.press("Enter");
    expect(await until(() => cursorRow(p).startsWith("▸ Dune") || cursorRow(p).startsWith("▾ Dune"))).toBe(true);
    expect(rememberedScope()).toEqual(["Atreides"]);

    p.press("L");
    expect(await until(() => title(p) === "Atreides / Dune")).toBe(true);
    expect(await until(() => rememberedScope().join(" / ") === "Atreides / Dune")).toBe(true);
  }, 30_000);
});

describe.skipIf(!hasTmux)("the context key prompt says when the context key is taken", () => {
  const server = startServer("tms-picker-key-taken");
  const pickers: Picker[] = [];
  const AGENT = "0f2b99a2-a758-4301-877e-b3acf4c23d1a";
  const members = [
    ["impl-quotas", ARRAKIS],
    ["caladan-docs", "Atreides / Caladan"],
  ] as const;

  const ok = async (ran: Promise<{ exitCode: number; stderr: string }>) => {
    const { exitCode, stderr } = await ran;
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  };
  const payload = (agentId: string) =>
    JSON.stringify({ v: 1, mod: "0.1.0", session_id: agentId, config_dir: "/home/paul/.claude", cwd: "/home/paul/giedi" });
  const type = (p: Picker, text: string) => {
    for (const key of text) p.press(key === " " ? "Space" : key);
  };
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };

  /**
   * A store of its own: "Atreides" holds "Arrakis" and "Caladan", both shown, and "Giedi", archived, with
   * the context history of `AGENT` from the session "giedi-ops" while it was a member.
   */
  const fresh = async () => {
    const tms = cli(server);
    for (const [name, path] of members) await ok(tms("context", "adopt", path, "--session", name));
    await ok(tms("context", "adopt", "Atreides / Giedi", "--session", "giedi-ops"));
    const inside = cli(server, { session: "giedi-ops", env: { XDG_STATE_HOME: tms.stateHome, TMS_CONFIG_PATH: tms.configPath } });
    await ok(inside.withStdin(payload(AGENT), "agent", "start"));
    await ok(tms("context", "release", "--session", "giedi-ops"));
    return tms;
  };
  /** The picker on `tms`'s store, from "scratch" in no context, with every heading unfolded and the context key prompt open on "Arrakis". */
  const prompt = async (tms: Cli) => {
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await p.shows("scratch (current)", 5000)).toBe(true);
    await unfoldAll(p);
    await goTo(p, "▾ Arrakis");
    p.press("r", "k");
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Arrakis "))).toBe(true);
    return p;
  };

  beforeAll(() => {
    for (const name of [...members.map(([name]) => name), "giedi-ops", "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: The context key I type is taken", async () => {
    const tms = await fresh();
    expect((await tms("context", "list")).stdout).toContain("  Giedi (archived)\n");
    expect((await tms("context", "history", "Atreides / Giedi")).stdout).toContain(AGENT);
    const p = await prompt(tms);

    // A context that is shown: the line says so, and enter leaves the prompt open.
    p.press("C-u");
    type(p, "Caladan");
    expect(await until(() => footer(p) === ' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists')).toBe(true);
    p.press("Enter");
    await Bun.sleep(300);
    expect(footer(p)).toBe(' context key of Atreides / Arrakis → Caladan    "Atreides / Caladan" already exists');

    // An archived one: the line is on screen before enter.
    p.press("C-u");
    type(p, "Giedi");
    expect(await until(() => footer(p) === " context key of Atreides / Arrakis → Giedi    replaces an archived context")).toBe(true);
    expect((await tms("context", "list")).stdout).toContain("  Giedi (archived)\n");

    p.press("Enter");
    expect(await cursorOn(p, "▾ Giedi")).toBe(true);
    expect(heading(p, "Arrakis")).toBe("");
    expect((await tms("context", "list")).stdout).toBe(["Atreides", "  Caladan", "    - caladan-docs", "  Giedi", "    - impl-quotas", ""].join("\n"));
    const history = await tms("context", "history", "Atreides / Giedi");
    expect(history.exitCode).toBe(0);
    expect(history.stdout).not.toContain(AGENT);
  }, 30_000);

  test("Scenario: Data that is out of date is read again, and nothing is cleared unannounced", async () => {
    const tms = await fresh();
    const p = await prompt(tms);
    p.press("C-u");
    type(p, "Giedi");
    expect(await until(() => footer(p) === " context key of Atreides / Arrakis → Giedi    replaces an archived context")).toBe(true);

    await ok(tms("context", "adopt", "Atreides / Giedi", "--session", "giedi-ops"));
    const before = (await tms("context", "list")).stdout;
    expect(before).toBe(
      ["Atreides", "  Arrakis", "    - impl-quotas", "  Caladan", "    - caladan-docs", "  Giedi", "    - giedi-ops", ""].join("\n"),
    );
    p.press("Enter");

    expect(await until(() => footer(p) === ' context key of Atreides / Arrakis → Giedi    "Atreides / Giedi" already exists')).toBe(true);
    // The view was read again: "Giedi" is a heading now.
    expect(await until(() => heading(p, "Giedi") !== "")).toBe(true);
    expect((await tms("context", "list")).stdout).toBe(before);
    expect((await tms("context", "history", "Atreides / Giedi")).stdout).toContain(AGENT);
  }, 30_000);

  test("a context archived since the last read gets its line, and only a second enter clears it", async () => {
    const tms = await fresh();
    const p = await prompt(tms);
    p.press("C-u");
    type(p, "Ix");
    expect(await until(() => footer(p) === " context key of Atreides / Arrakis → Ix    enter save · esc cancel")).toBe(true);

    await ok(tms("context", "adopt", "Atreides / Ix", "--session", "giedi-ops"));
    await ok(tms("context", "release", "--session", "giedi-ops"));
    const before = (await tms("context", "list")).stdout;
    expect(before).toContain("  Ix (archived)\n");
    p.press("Enter");

    // The store's own message, which names a flag, is never shown.
    expect(await until(() => footer(p) === " context key of Atreides / Arrakis → Ix    replaces an archived context")).toBe(true);
    await Bun.sleep(300);
    expect(footer(p)).not.toContain("--replace-archived");
    expect((await tms("context", "list")).stdout).toBe(before);

    p.press("Enter");
    expect(await cursorOn(p, "▾ Ix")).toBe(true);
    expect((await tms("context", "list")).stdout).not.toContain("Arrakis");
  }, 30_000);
});

describe.skipIf(!hasTmux)("an edited heading is on screen after the edit", () => {
  const server = startServer("tms-picker-heading-after-edit");
  const tms = cli(server);
  const pickers: Picker[] = [];
  const members = [
    ["impl-quotas", ARRAKIS],
    ["caladan-docs", "Atreides / Caladan"],
    ["feyd", "Harkonnen"],
  ] as const;

  const inStore = <T>(use: (db: ReturnType<typeof openStore>) => T): T => {
    const db = openStore({ XDG_STATE_HOME: tms.stateHome });
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  const rememberedScope = () => inStore((db) => readRemembered(db).scope);
  /** The title of the session pane, from its top border; empty when it has none. */
  const title = (p: Picker) => p.screen().split("\n")[0]!.match(/^┌─ (.*?) ─+┐$/)?.[1] ?? "";
  const list = async () => (await tms("context", "list")).stdout;
  const type = (p: Picker, text: string) => {
    for (const key of text) p.press(key === " " ? "Space" : key);
  };
  const goTo = async (p: Picker, label: string) => {
    p.press("Home");
    for (let i = 0; i < 12 && !(await cursorOn(p, label, 300)); i++) p.press("Down");
    expect(await cursorOn(p, label)).toBe(true);
  };
  /** Types `text` as the query and leaves the input, so the query stays in place. */
  const query = async (p: Picker, text: string) => {
    p.press("/");
    type(p, text);
    p.press("Escape");
    expect(await p.shows(`/${text} · esc clears`)).toBe(true);
  };
  /** Whether the cursor is on the heading whose text starts with `starts`, folded or not. */
  const cursorOnHeading = (p: Picker, starts: string) =>
    until(() => cursorRow(p).startsWith(`▸ ${starts}`) || cursorRow(p).startsWith(`▾ ${starts}`));
  const noQuery = (p: Picker) => until(() => footer(p).includes("r rename") && !footer(p).includes("esc clears"));

  /** Every context back under its own context key, with no title. */
  const reset = async () => {
    if (/^  Dune\b/m.test(await list())) expect((await tms("context", "rename", "Atreides / Dune", "Arrakis")).exitCode).toBe(0);
    for (const path of [ARRAKIS, "Harkonnen"]) expect((await tms("context", "title", path, "")).exitCode).toBe(0);
  };
  /** The picker, from "scratch" in no context, in the contexts view at `scope`, every heading folded. */
  const open = async (scope: string[]) => {
    inStore((db) => remember(db, { scope }));
    const p = picker(tms, server, { session: "scratch", width: 200 });
    pickers.push(p);
    expect(await showsContextsView(p, 5000)).toBe(true);
    expect(await until(() => title(p) === scope.join(" / "), 5000)).toBe(true);
    return p;
  };

  beforeAll(async () => {
    for (const name of [...members.map(([name]) => name), "scratch"]) server.tmux("new-session", "-d", "-s", name, "cat");
    for (const [name, path] of members) expect((await tms("context", "adopt", path, "--session", name)).exitCode).toBe(0);
  });

  afterAll(() => {
    for (const p of pickers) p.close();
    server.kill();
  });

  test("Scenario: A query that would hide the renamed heading is cleared", async () => {
    await reset();
    const p = await open([]);
    expect(heading(p, "Atreides")).toStartWith("▸ ");
    await query(p, "arr");
    await goTo(p, heading(p, "Arrakis"));

    p.press("r", "k", "C-u");
    type(p, "Dune");
    expect(await until(() => footer(p).startsWith(" context key of Atreides / Arrakis → Dune "))).toBe(true);
    p.press("Enter");
    expect(await noQuery(p)).toBe(true);
    expect(await cursorOnHeading(p, "Dune")).toBe(true);
    expect(heading(p, "Atreides")).toStartWith("▾ ");
    expect(await list()).toContain("  Dune\n");

    // A title, with a query in place. The query still matches the heading by its context key, so the
    // step checks that a completed edit clears it, not that it would have hidden the heading.
    await query(p, "dune");
    await goTo(p, heading(p, "Dune"));
    p.press("r", "t");
    expect(await until(() => footer(p).startsWith(" title of Atreides / Dune → "))).toBe(true);
    type(p, "Spice quotas");
    p.press("Enter");
    expect(await noQuery(p)).toBe(true);
    expect(await cursorOnHeading(p, "Spice quotas · Dune")).toBe(true);
    expect(await list()).toContain("  Dune — Spice quotas\n");
  }, 30_000);

  test("Scenario: An edit outside the scope resets it, and an edit of the scope's own context does not", async () => {
    await reset();
    const p = await open(["Atreides", "Arrakis"]);
    // Nothing inside the scope matches, so the matches come from all contexts.
    await query(p, "Harkonnen");
    await goTo(p, heading(p, "Harkonnen"));
    p.press("r", "t");
    expect(await until(() => footer(p).startsWith(" title of Harkonnen → "))).toBe(true);
    type(p, "Giedi plans");
    p.press("Enter");
    expect(await noQuery(p)).toBe(true);
    expect(await until(() => title(p) === "")).toBe(true);
    expect(await cursorOnHeading(p, "Giedi plans · Harkonnen")).toBe(true);
    expect(await until(() => rememberedScope().length === 0)).toBe(true);

    const q = await open(["Atreides", "Arrakis"]);
    await query(q, "Arrakis");
    await goTo(q, heading(q, "Arrakis"));
    q.press("r", "k", "C-u");
    type(q, "Dune");
    expect(await until(() => footer(q).startsWith(" context key of Atreides / Arrakis → Dune "))).toBe(true);
    q.press("Enter");
    expect(await noQuery(q)).toBe(true);
    expect(await until(() => title(q) === "Atreides / Dune")).toBe(true);
    expect(await until(() => shown(q)[0]?.startsWith("▌") ?? false)).toBe(true);
    expect(cursorRow(q)).toBe("impl-quotas");
    expect(await until(() => rememberedScope().join(" / ") === "Atreides / Dune")).toBe(true);
  }, 30_000);

  test("Scenario: A cancelled edit leaves the query", async () => {
    await reset();
    const p = await open([]);
    await query(p, "arr");
    await goTo(p, heading(p, "Arrakis"));
    const rows = shown(p);
    const navigation = footer(p);

    p.press("r");
    expect(await until(() => footer(p) === CHOICE)).toBe(true);
    p.press("Escape");
    expect(await until(() => footer(p) === navigation)).toBe(true);
    expect(footer(p)).toContain("/arr · esc clears");
    expect(shown(p)).toEqual(rows);
  }, 30_000);
});
