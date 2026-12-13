import { describe, expect, test } from "bun:test";
import { fitHeading, fitScopeTitle, type FittedHeading } from "../src/ui/heading";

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

describe("fitScopeTitle", () => {
  const arrakis = { path: ["Atreides", "Arrakis"], title: "Spice operations" };
  const whole = "Atreides / Arrakis · Spice operations";

  test("Scenario: Path and title", () => {
    expect(fitScopeTitle(arrakis, 80)).toBe(whole);
    expect(fitScopeTitle(arrakis, Bun.stringWidth(whole))).toBe(whole);
    expect(fitScopeTitle({ path: ["Atreides", "Arrakis"] }, 80)).toBe("Atreides / Arrakis");
    // A title that is only an ellipsis is still shown whole when it fits.
    expect(fitScopeTitle({ path: ["Atreides"], title: "…" }, 80)).toBe("Atreides · …");
    // An empty title counts as none.
    expect(fitScopeTitle({ path: ["Atreides", "Arrakis"], title: "" }, 80)).toBe("Atreides / Arrakis");
  });

  test("at everything, with no suffix, the title is empty", () => {
    expect(fitScopeTitle({ path: [] }, 80)).toBe("");
    expect(fitScopeTitle({ path: [], suffix: " · 2 need you" }, 80)).toBe(" · 2 need you");
  });

  test("Scenario: The scope's title is cut first", () => {
    for (let columns = Bun.stringWidth(whole) - 1; columns >= Bun.stringWidth("Atreides / Arrakis · S…"); columns--) {
      const fitted = fitScopeTitle(arrakis, columns);
      expect(fitted.startsWith("Atreides / Arrakis · ")).toBe(true);
      expect(fitted.endsWith("…")).toBe(true);
      expect("Spice operations".startsWith(fitted.slice("Atreides / Arrakis · ".length, -1))).toBe(true);
      expect(Bun.stringWidth(fitted)).toBe(columns);
    }
    expect(fitScopeTitle(arrakis, Bun.stringWidth("Atreides / Arrakis · S…"))).toBe("Atreides / Arrakis · S…");
  });

  test("when no character of the scope's title is left, it goes with its mark", () => {
    const path = "Atreides / Arrakis";
    for (let columns = Bun.stringWidth("Atreides / Arrakis · S…") - 1; columns >= Bun.stringWidth(path); columns--) {
      expect(fitScopeTitle(arrakis, columns)).toBe(path);
    }
  });

  test("Scenario: Then the path is cut from its start", () => {
    const deep = { path: ["Atreides", "Arrakis", "Spice quotas"], title: "Quota rules for the harvesters" };
    const path = "Atreides / Arrakis / Spice quotas";
    for (let columns = Bun.stringWidth(path) - 1; columns >= Bun.stringWidth("…as"); columns--) {
      const fitted = fitScopeTitle(deep, columns);
      expect(fitted.startsWith("…")).toBe(true);
      expect(fitted).not.toContain("·");
      expect(path.endsWith(fitted.slice(1))).toBe(true);
      expect(Bun.stringWidth(fitted)).toBe(columns);
    }
    // The scope's own context key is the last to go.
    expect(fitScopeTitle(deep, Bun.stringWidth("…Spice quotas"))).toBe("…Spice quotas");
    expect(fitScopeTitle(deep, 5)).toBe("…otas");
    expect(fitScopeTitle(deep, 1)).toBe("…");
    expect(fitScopeTitle(deep, 0)).toBe("");
  });

  test("Scenario: A suffix is never cut", () => {
    const suffix = " · 2 outside need you";
    const scope = { ...arrakis, suffix };
    expect(fitScopeTitle(scope, 80)).toBe(whole + suffix);
    for (const columns of [Bun.stringWidth(whole + suffix) - 1, 30, 25, 10, 3, 0]) {
      const fitted = fitScopeTitle(scope, columns);
      expect(fitted.endsWith(suffix)).toBe(true);
      expect(Bun.stringWidth(fitted)).toBe(Math.max(columns, Bun.stringWidth(suffix)));
    }
    // The suffix takes its room first: the title is cut, then the path.
    expect(fitScopeTitle(scope, Bun.stringWidth("Atreides / Arrakis · Spice…" + suffix))).toBe("Atreides / Arrakis · Spice…" + suffix);
    expect(fitScopeTitle(scope, Bun.stringWidth("…Arrakis" + suffix))).toBe("…Arrakis" + suffix);
  });

  test("wide characters are never split, at either end", () => {
    const wide = { path: ["砂丘", "香料割当"], title: "収穫機の規則" };
    // "砂丘 / 香料割当 · 収穫機の規則" is 4 + 3 + 8 + 3 + 12 = 30 columns.
    expect(fitScopeTitle(wide, 30)).toBe("砂丘 / 香料割当 · 収穫機の規則");
    // 20: the path and its mark take 18, leaving room for the ellipsis only, so the title goes.
    expect(fitScopeTitle(wide, 20)).toBe("砂丘 / 香料割当");
    expect(fitScopeTitle(wide, 22)).toBe("砂丘 / 香料割当 · 収…");
    // The path cut from its start: 6 columns hold the ellipsis and two wide characters, with one left over.
    expect(fitScopeTitle(wide, 6)).toBe("…割当");
    expect(Bun.stringWidth(fitScopeTitle(wide, 6))).toBe(5);
  });
});
