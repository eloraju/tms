import type { Database } from "bun:sqlite";

export interface Remembered {
  preview: boolean;
  scope: readonly string[];
}

export const NOTHING_REMEMBERED: Remembered = { preview: false, scope: [] };

const VALID: { [K in keyof Remembered]: (value: unknown) => value is Remembered[K] } = {
  preview: (value): value is boolean => typeof value === "boolean",
  scope: (value): value is string[] => Array.isArray(value) && value.every((key) => typeof key === "string"),
};

export function readRemembered(db: Database): Remembered {
  const stored = new Map(db.query<{ key: string; value: string }, []>("SELECT key, value FROM picker").all().map((r) => [r.key, r.value]));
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

export function remember(db: Database, patch: Partial<Remembered>): void {
  const upsert = db.query<null, [string, string]>(
    "INSERT INTO picker (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  );
  db.transaction(() => {
    for (const [key, value] of Object.entries(patch)) if (value !== undefined) upsert.run(key, JSON.stringify(value));
  })();
}
