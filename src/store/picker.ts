/**
 * What the picker remembers (ADR #43): one value of each for the picker as a whole, kept in the
 * store's `picker` table as JSON text and written when it changes.
 */
import type { Database } from "bun:sqlite";

/** What the picker remembers. A later scene adds the scope. */
export interface Remembered {
  /** Whether the preview is shown. */
  preview: boolean;
}

/**
 * What the picker opens with when nothing is remembered: the preview hidden. This module imports
 * `bun:sqlite` only as a type, so it loads without it.
 */
export const NOTHING_REMEMBERED: Remembered = { preview: false };

/** Whether a parsed value has the type of the default it stands in for. */
const sameType = (value: unknown, fallback: unknown) => typeof value === typeof fallback;

/**
 * What the picker remembers, read from the store. A missing row, or a value that does not parse to
 * the expected type, reads as the default: a remembered value never stops the picker from opening.
 */
export function readRemembered(db: Database): Remembered {
  const rows = db.query<{ key: string; value: string }, []>("SELECT key, value FROM picker").all();
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const read = <K extends keyof Remembered>(key: K): Remembered[K] => {
    const text = stored.get(key);
    if (text === undefined) return NOTHING_REMEMBERED[key];
    try {
      const value: unknown = JSON.parse(text);
      return sameType(value, NOTHING_REMEMBERED[key]) ? (value as Remembered[K]) : NOTHING_REMEMBERED[key];
    } catch {
      return NOTHING_REMEMBERED[key];
    }
  };
  return { preview: read("preview") };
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
