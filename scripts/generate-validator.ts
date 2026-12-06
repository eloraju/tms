// Compiles schema/config.schema.json into a standalone validator, so tms doesn't load and compile
// the schema with Ajv at runtime (~80ms, too slow for `tms agent status` on every hook call).
// Run `bun run generate` after changing the schema; a test fails while the output is stale.
import Ajv2020 from "ajv/dist/2020";
import standaloneCode from "ajv/dist/standalone";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
export const SCHEMA_PATH = resolve(root, "schema/config.schema.json");
export const OUTPUT_PATH = resolve(root, "src/config/validate.generated.js");

export async function generateValidator(): Promise<string> {
  const schema = await Bun.file(SCHEMA_PATH).json();
  const ajv = new Ajv2020({ code: { source: true, esm: true }, useDefaults: true, allErrors: true, strict: true });
  const code = standaloneCode(ajv, ajv.compile(schema));
  return `// Generated from schema/config.schema.json by scripts/generate-validator.ts. Don't edit.\n// @ts-nocheck\n${code}\n`;
}

if (import.meta.main) {
  await Bun.write(OUTPUT_PATH, await generateValidator());
  console.log(`wrote ${OUTPUT_PATH}`);
}
