/**
 * What the picker remembers (ADR #43): one value of each for the picker as a whole, kept in the
 * store's `picker` table as JSON text and written when it changes.
 */
import type { Database } from "bun:sqlite";

/** What the picker remembers. */
export interface Remembered {
  /** Whether the preview is shown. */
  preview: boolean;
  /**
   * The scope of the contexts view, as a path of context keys from the top-level context down; empty
   * for everything. Kept as the path, not resolved: a context that comes back is the scope again.
   */
  scope: readonly string[];
}

/**
 * What the picker opens with when nothing is remembered: the preview hidden and the view at
 * everything. This module imports `bun:sqlite` only as a type, so it loads without it.
 */
export const NOTHING_REMEMBERED: Remembered = { preview: false, scope: [] };

/** Whether a parsed value is of the shape each remembered value must have. */
const VALID: { [K in keyof Remembered]: (value: unknown) => value is Remembered[K] } = {
  preview: (value): value is boolean => typeof value === "boolean",
  scope: (value): value is string[] => Array.isArray(value) && value.every((key) => typeof key === "string"),
};

/**
 * What the picker remembers, read from the store. A missing row, or a value that does not parse to
 * the expected shape, reads as the default: a remembered value never stops the picker from opening.
 */
export function readRemembered(db: Database): Remembered {
  const rows = db.query<{ key: string; value: string }, []>("SELECT key, value FROM picker").all();
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const read = <K extends keyof Remembered>(key: K): Remembered[K] => {
    const text = stored.get(key);
    if (text === undefined) return NOTHING_REMEMBERED[key];
    try {
      const value: unknown = JSON.parse(text);
      return VALID[key](value) ? value : NOTHING_REMEMBERED[key];
    } catch {
      return NOTHING_REMEMBERED[key];
    }
  };
  return { preview: read("preview"), scope: read("scope") };
}

/** Writes the values in `patch`, one upsert per key, in one transaction. */
export function remember(db: Database, patch: Partial<Remembered>): void {
  const upsert = db.query<null, [string, string]>(
    "INSERT INTO picker (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  );
  db.transaction(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) upsert.run(key, JSON.stringify(value));
    }
  })();
}
