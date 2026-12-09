import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, openStore } from "../src/store";
import { NOTHING_REMEMBERED, readRemembered, remember } from "../src/store/picker";

const scratchDirs: string[] = [];
const storeFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "tms-store-picker-"));
  scratchDirs.push(dir);
  return join(dir, "state.db");
};
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

/** Opens the store at `path`, runs `fn` on it, and closes it. */
const withStore = <T>(path: string, fn: (db: ReturnType<typeof openStore>) => T): T => {
  const db = openStore({ TMS_STATE_PATH: path });
  try {
    return fn(db);
  } finally {
    db.close();
  }
};

describe("what the picker remembers", () => {
  test("Scenario: A remembered value is read back by another connection", () => {
    const path = storeFile();
    withStore(path, (db) => remember(db, { preview: true }));
    expect(withStore(path, readRemembered)).toEqual({ preview: true, scope: [] });
  });

  test("a value remembered again replaces the first", () => {
    const path = storeFile();
    withStore(path, (db) => remember(db, { preview: true }));
    withStore(path, (db) => remember(db, { preview: false }));
    expect(withStore(path, readRemembered)).toEqual({ preview: false, scope: [] });
    expect(withStore(path, (db) => db.query("SELECT count(*) AS n FROM picker").get())).toEqual({ n: 1 });
  });

  test("an empty patch writes nothing", () => {
    const path = storeFile();
    withStore(path, (db) => remember(db, {}));
    expect(withStore(path, (db) => db.query("SELECT count(*) AS n FROM picker").get())).toEqual({ n: 0 });
  });

  describe("Scenario: Nothing remembered reads as the defaults", () => {
    test("no row for the preview: hidden", () => {
      expect(withStore(storeFile(), readRemembered)).toEqual(NOTHING_REMEMBERED);
      expect(NOTHING_REMEMBERED.preview).toBe(false);
    });

    for (const [what, value] of [
      ["not JSON", "shown"],
      ["JSON of another type", '"true"'],
      ["JSON null", "null"],
      ["an empty text", ""],
    ] as const) {
      test(`a value that is ${what}: hidden, and nothing is thrown`, () => {
        const path = storeFile();
        withStore(path, (db) => db.run("INSERT INTO picker (key, value) VALUES ('preview', ?)", [value]));
        expect(withStore(path, readRemembered)).toEqual({ preview: false, scope: [] });
      });
    }

    test("a row for a key the picker does not know is left alone", () => {
      const path = storeFile();
      withStore(path, (db) => db.run("INSERT INTO picker (key, value) VALUES ('arrakis', '1')"));
      expect(withStore(path, readRemembered)).toEqual({ preview: false, scope: [] });
    });
  });

  describe("Scenario: The scope is read back", () => {
    test('the scope "Atreides / Arrakis" is read back by another connection', () => {
      const path = storeFile();
      withStore(path, (db) => remember(db, { scope: ["Atreides", "Arrakis"] }));
      expect(withStore(path, readRemembered)).toEqual({ preview: false, scope: ["Atreides", "Arrakis"] });
    });

    test("a scope remembered again replaces the first, and everything is remembered as the empty path", () => {
      const path = storeFile();
      withStore(path, (db) => remember(db, { scope: ["Atreides", "Arrakis"] }));
      withStore(path, (db) => remember(db, { scope: [] }));
      expect(withStore(path, readRemembered).scope).toEqual([]);
    });

    test("the scope and the preview are remembered apart", () => {
      const path = storeFile();
      withStore(path, (db) => remember(db, { scope: ["Harkonnen"] }));
      withStore(path, (db) => remember(db, { preview: true }));
      expect(withStore(path, readRemembered)).toEqual({ preview: true, scope: ["Harkonnen"] });
    });

    test("no row for the scope: everything", () => {
      expect(withStore(storeFile(), readRemembered).scope).toEqual([]);
    });

    for (const [what, value] of [
      ["not JSON", "Atreides"],
      ["a text, not an array", '"Atreides"'],
      ["an object", '{"0":"Atreides"}'],
      ["an array with a number in it", '["Atreides",7]'],
      ["an array with null in it", '["Atreides",null]'],
      ["JSON null", "null"],
      ["an empty text", ""],
    ] as const) {
      test(`a scope that is ${what}: everything, and nothing is thrown`, () => {
        const path = storeFile();
        withStore(path, (db) => db.run("INSERT INTO picker (key, value) VALUES ('scope', ?)", [value]));
        expect(withStore(path, readRemembered)).toEqual({ preview: false, scope: [] });
      });
    }
  });

  test("a store at version 3 opens with the picker table, its contexts as they were", () => {
    const path = storeFile();
    const old = openStore({ TMS_STATE_PATH: path }, MIGRATIONS.slice(0, 3));
    old.run("INSERT INTO contexts (id, parent_id, context_key, recorded_at) VALUES (1, NULL, 'Atreides', 0)");
    old.close();
    withStore(path, (db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 4 });
      expect(db.query("SELECT context_key FROM contexts").all()).toEqual([{ context_key: "Atreides" }]);
      expect(readRemembered(db)).toEqual({ preview: false, scope: [] });
    });
  });
});
