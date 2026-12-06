// Puts the files of the tms mod (mod/) into a module, so the compiled binary carries them and
// `tms agent mod path` can unpack them. Run `bun run generate` after changing the mod; a test
// fails while the output is stale.
import { Glob } from "bun";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
export const MOD_PATH = resolve(root, "mod");
export const OUTPUT_PATH = resolve(root, "src/commands/agent/mod.generated.ts");

/** What an install needs: the manifests, the hooks module and its type contract. Not the tests. */
const SHIPPED = [".claude-plugin/*.json", "hooks/**/*.{ts,tsx,json}", "types/**/*.d.ts", "README.md"];

export async function generateMod(): Promise<string> {
  const paths = new Set<string>();
  for (const pattern of SHIPPED) {
    for await (const path of new Glob(pattern).scan({ cwd: MOD_PATH, dot: true })) paths.add(path);
  }
  const entries = await Promise.all(
    [...paths].sort().map(async (path) => `  ${JSON.stringify(path)}: ${JSON.stringify(await Bun.file(resolve(MOD_PATH, path)).text())},`),
  );
  return [
    "// Generated from mod/ by scripts/generate-mod.ts. Don't edit.",
    "/** The files of the tms mod, by their path in the mod's folder. */",
    "export const MOD_FILES: Record<string, string> = {",
    ...entries,
    "};",
    "",
  ].join("\n");
}

if (import.meta.main) {
  await Bun.write(OUTPUT_PATH, await generateMod());
  console.log(`wrote ${OUTPUT_PATH}`);
}
