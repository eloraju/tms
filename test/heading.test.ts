import { describe, expect, test } from "bun:test";
import { fitHeading, type FittedHeading } from "../src/heading";

/** The columns a fitted heading takes on its row, as the picker draws it. */
function width(f: FittedHeading): number {
  return Bun.stringWidth(f.text + (f.contextKey === null ? "" : ` · ${f.contextKey}`) + (f.count === null ? "" : ` (${f.count})`));
}

const heading = { title: "Quota rules for the harvesters", contextKey: "Spice quotas", count: 3 };
// "Quota rules for the harvesters · Spice quotas (3)"
const all = Bun.stringWidth("Quota rules for the harvesters · Spice quotas (3)");

describe("fitHeading", () => {
  test("everything fits: the title, the context key and the count are all shown", () => {
    const fitted = fitHeading(heading, all);
    expect(fitted).toEqual({ text: "Quota rules for the harvesters", contextKey: "Spice quotas", count: 3 });
    expect(width(fitted)).toBe(all);
  });

  test("one column too few: the context key goes, whole, and the title is whole", () => {
    expect(fitHeading(heading, all - 1)).toEqual({ text: "Quota rules for the harvesters", contextKey: null, count: 3 });
  });

  test("an unfolded heading has no count and needs no room for one", () => {
    const open = { ...heading, count: null };
    const fits = Bun.stringWidth("Quota rules for the harvesters · Spice quotas");
    expect(fitHeading(open, fits)).toEqual({ text: "Quota rules for the harvesters", contextKey: "Spice quotas", count: null });
    expect(fitHeading(open, fits - 1)).toEqual({ text: "Quota rules for the harvesters", contextKey: null, count: null });
  });

  test("too few columns for the title and the count: the title is cut at its end, the count kept whole", () => {
    const titleAndCount = Bun.stringWidth("Quota rules for the harvesters (3)");
    expect(fitHeading(heading, titleAndCount).text).toBe("Quota rules for the harvesters");
    for (const columns of [titleAndCount - 1, 20, 10, 6]) {
      const fitted = fitHeading(heading, columns);
      expect(fitted.contextKey).toBeNull();
      expect(fitted.count).toBe(3);
      expect(fitted.text.endsWith("…")).toBe(true);
      expect(heading.title.startsWith(fitted.text.slice(0, -1))).toBe(true);
      expect(fitted.text.length).toBeGreaterThan(1);
      expect(width(fitted)).toBe(columns);
    }
  });

  test("the count is never cut, even when nothing else fits", () => {
    const fitted = fitHeading(heading, 3);
    expect(fitted.count).toBe(3);
    expect(fitted.contextKey).toBeNull();
    expect(Bun.stringWidth(fitted.text)).toBeLessThanOrEqual(1);
  });

  test("with no title, the context key is the text, and is cut at its end when too long", () => {
    const untitled = { contextKey: "Atreides", count: 2 };
    expect(fitHeading(untitled, 40)).toEqual({ text: "Atreides", contextKey: null, count: 2 });
    expect(fitHeading(untitled, Bun.stringWidth("Atreides (2)"))).toEqual({ text: "Atreides", contextKey: null, count: 2 });
    const cut = fitHeading(untitled, 8);
    expect(cut).toEqual({ text: "Atr…", contextKey: null, count: 2 });
    expect(width(cut)).toBe(8);
  });

  test("an empty title counts as no title", () => {
    expect(fitHeading({ title: "", contextKey: "Atreides", count: null }, 40)).toEqual({
      text: "Atreides",
      contextKey: null,
      count: null,
    });
  });

  test("wide characters are never split, and widths are counted in columns", () => {
    const wide = { title: "砂丘の香料割当", contextKey: "Spice", count: null };
    // Each character takes two columns: the whole title is 14.
    expect(fitHeading(wide, 14)).toEqual({ text: "砂丘の香料割当", contextKey: null, count: null });
    // 8 columns: three characters (6) and the ellipsis (1); a fourth would make 9.
    const cut = fitHeading(wide, 8);
    expect(cut.text).toBe("砂丘の…");
    expect(Bun.stringWidth(cut.text)).toBe(7);
    expect(fitHeading(wide, 7).text).toBe("砂丘の…");
  });

  test("a character made of several code points is cut whole or not at all", () => {
    const flags = { title: "🇫🇮🇫🇮🇫🇮", contextKey: "Flags", count: null };
    const cut = fitHeading(flags, 5);
    expect(cut.text).toBe("🇫🇮🇫🇮…");
  });
});
