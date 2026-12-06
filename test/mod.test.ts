import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
import { generateMod, OUTPUT_PATH } from "../scripts/generate-mod";
import { modDir, unpack } from "../src/commands/agent/mod";
import { MOD_FILES } from "../src/commands/agent/mod.generated";
import { instructions, MOD_NEEDS } from "../src/commands/agent/setup";

const scratch = () => mkdtempSync(join(tmpdir(), "tms-mod-"));

describe("the embedded mod", () => {
  test("is what mod/ holds now (run `bun run generate` when this fails)", async () => {
    expect(readFileSync(OUTPUT_PATH, "utf8")).toBe(await generateMod());
  });

  test("has the tms version, in its manifest and in what it reports", () => {
    expect(JSON.parse(MOD_FILES[".claude-plugin/plugin.json"]!).version).toBe(version);
    expect(MOD_FILES["hooks/version.ts"]).toContain(`MOD_VERSION = '${version}'`);
  });

  test("is a marketplace with the one plugin, and leaves the tests out", () => {
    const marketplace = JSON.parse(MOD_FILES[".claude-plugin/marketplace.json"]!);
    expect(marketplace.plugins.map((p: { name: string }) => p.name)).toEqual(["tms"]);
    expect(Object.keys(MOD_FILES).filter((path) => path.startsWith("tests/"))).toEqual([]);
    expect(Object.keys(MOD_FILES)).toContain("hooks/register.ts");
  });
});

describe("modDir", () => {
  test("is under $XDG_DATA_HOME, else ~/.local/share", () => {
    expect(modDir({ XDG_DATA_HOME: "/home/paul/data" })).toBe("/home/paul/data/tms/mod");
    expect(modDir({})).toEndWith("/.local/share/tms/mod");
  });
});

describe("unpack", () => {
  const files = { "hooks/a.ts": "export const a = 1\n", ".claude-plugin/plugin.json": "{}\n" };

  test("writes every file into a missing folder", () => {
    const dir = join(scratch(), "tms", "mod");
    expect(unpack(files, dir)).toBe(true);
    expect(readFileSync(join(dir, "hooks/a.ts"), "utf8")).toBe(files["hooks/a.ts"]);
    expect(readFileSync(join(dir, ".claude-plugin/plugin.json"), "utf8")).toBe("{}\n");
  });

  test("leaves a folder that already holds these files alone", () => {
    const dir = join(scratch(), "mod");
    unpack(files, dir);
    const long = new Date(2000, 0, 1);
    utimesSync(join(dir, "hooks/a.ts"), long, long);
    expect(unpack(files, dir)).toBe(false);
    expect(statSync(join(dir, "hooks/a.ts")).mtime).toEqual(long);
  });

  test("replaces a folder from another version, and what that version left behind", () => {
    const dir = join(scratch(), "mod");
    unpack({ ...files, "hooks/old.ts": "export const old = 1\n" }, dir);
    writeFileSync(join(dir, "hooks/a.ts"), "export const a = 0\n");
    expect(unpack(files, dir)).toBe(true);
    expect(readFileSync(join(dir, "hooks/a.ts"), "utf8")).toBe(files["hooks/a.ts"]);
    expect(existsSync(join(dir, "hooks/old.ts"))).toBe(false);
  });
});

describe("the setup text", () => {
  const text = instructions();

  test("leads with installing the mod, before the hooks", () => {
    const install = text.indexOf('claude plugin install tms --marketplace "$(tms agent mod path)"');
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(text.indexOf("## Map your harness's lifecycle events"));
  });

  test("says how to check the mod, which Claude Code it needs, and that it wins over hooks", () => {
    expect(text).toContain("@agent_mod");
    expect(text).toContain(`Claude Code ${MOD_NEEDS} or later`);
    expect(text).toContain("the mod wins");
    expect(text).toContain("/reload-plugins");
  });
});
