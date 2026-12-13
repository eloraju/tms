import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modDir } from "../../config/paths";

export { modDir };

export function unpack(files: Record<string, string>, dir: string): boolean {
  const isCurrent = Object.entries(files).every(([path, text]) => {
    try {
      return readFileSync(join(dir, path), "utf8") === text;
    } catch {
      return false;
    }
  });
  if (isCurrent) return false;
  if (existsSync(dir)) rmSync(dir, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return true;
}

export async function mod(args: string[]): Promise<boolean> {
  if (args[0] !== "path" || args.length > 1) return false;
  // Lazy-loaded so hook commands don't load the embedded mod bundle.
  const { MOD_FILES } = await import("./mod.generated");
  const dir = modDir();
  unpack(MOD_FILES, dir);
  console.log(dir);
  return true;
}
