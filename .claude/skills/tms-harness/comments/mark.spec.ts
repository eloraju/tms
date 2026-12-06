import { describe, expect, test } from "bun:test";
import { isOurs, MARK, unmark, withMark } from "./mark.ts";

describe("the mark", () => {
  test("is a last line naming only the harness", () => {
    expect(MARK).toBe("<!-- tms-harness -->");
    expect(withMark("Answer: yes")).toBe("Answer: yes\n<!-- tms-harness -->");
  });

  test("is added once to a body that already ends with it", () => {
    expect(withMark(`Answer: yes\n${MARK}`)).toBe(`Answer: yes\n${MARK}`);
    expect(withMark(`Answer: yes\n\n${MARK}\n`)).toBe(`Answer: yes\n${MARK}`);
  });

  test("refuses a body that is empty, or only the mark", () => {
    for (const body of ["", "  \n", MARK, `\n${MARK}\n`]) {
      expect(() => withMark(body)).toThrow("the body is empty");
    }
  });

  test("is ours only as the last line", () => {
    expect(isOurs(`Fix: abc1234\n${MARK}`)).toBe(true);
    expect(isOurs(`Fix: abc1234\n${MARK}\n\n`)).toBe(true);
    expect(isOurs(MARK)).toBe(true);
    expect(isOurs("Fix: abc1234")).toBe(false);
    expect(isOurs(`${MARK}\nFix: abc1234`)).toBe(false);
    expect(isOurs(`see ${MARK}`)).toBe(false);
  });

  test("is taken off with the space before it, and a body without it is kept as it is", () => {
    expect(unmark(`Answer: yes\n\n${MARK}\n`)).toBe("Answer: yes");
    expect(unmark("Answer: yes\n")).toBe("Answer: yes\n");
  });
});
