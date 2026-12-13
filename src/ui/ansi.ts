import { RGBA, StyledText, TextAttributes, type TextChunk } from "@opentui/core";

interface Style {
  fg?: RGBA;
  bg?: RGBA;
  attributes: number;
}

const ATTR_ON: Record<number, number> = {
  1: TextAttributes.BOLD,
  2: TextAttributes.DIM,
  3: TextAttributes.ITALIC,
  4: TextAttributes.UNDERLINE,
  5: TextAttributes.BLINK,
  7: TextAttributes.INVERSE,
  8: TextAttributes.HIDDEN,
  9: TextAttributes.STRIKETHROUGH,
};

const ATTR_OFF: Record<number, number> = {
  22: TextAttributes.BOLD | TextAttributes.DIM,
  23: TextAttributes.ITALIC,
  24: TextAttributes.UNDERLINE,
  25: TextAttributes.BLINK,
  27: TextAttributes.INVERSE,
  28: TextAttributes.HIDDEN,
  29: TextAttributes.STRIKETHROUGH,
};

// CSI sequences (SGR is the only one acted on) and OSC sequences, which capture-pane -e can emit.
const ESCAPE = /\x1b\[([0-9;:]*)([A-Za-z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** Converts `capture-pane -e` output into styled text. Unknown escapes are dropped. */
export function ansiToStyled(input: string): StyledText {
  const chunks: TextChunk[] = [];
  let style: Style = { attributes: 0 };
  let last = 0;

  const push = (text: string) => {
    if (text === "") return;
    chunks.push({ __isChunk: true, text, fg: style.fg, bg: style.bg, attributes: style.attributes });
  };

  for (const match of input.matchAll(ESCAPE)) {
    push(input.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[2] === "m") style = applySgr(style, match[1] ?? "");
  }
  push(input.slice(last));
  return new StyledText(chunks);
}

function applySgr(prev: Style, params: string): Style {
  const style = { ...prev };
  const codes = params === "" ? [0] : params.split(/[;:]/).map((p) => Number(p) || 0);

  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!;
    if (code === 0) {
      style.fg = undefined;
      style.bg = undefined;
      style.attributes = 0;
    } else if (ATTR_ON[code]) {
      style.attributes |= ATTR_ON[code];
    } else if (ATTR_OFF[code]) {
      style.attributes &= ~ATTR_OFF[code];
    } else if (code >= 30 && code <= 37) {
      style.fg = RGBA.fromIndex(code - 30);
    } else if (code >= 90 && code <= 97) {
      style.fg = RGBA.fromIndex(code - 90 + 8);
    } else if (code >= 40 && code <= 47) {
      style.bg = RGBA.fromIndex(code - 40);
    } else if (code >= 100 && code <= 107) {
      style.bg = RGBA.fromIndex(code - 100 + 8);
    } else if (code === 39) {
      style.fg = undefined;
    } else if (code === 49) {
      style.bg = undefined;
    } else if (code === 38 || code === 48) {
      let color: RGBA | undefined;
      if (codes[i + 1] === 5) {
        color = RGBA.fromIndex(codes[i + 2] ?? 0);
        i += 2;
      } else if (codes[i + 1] === 2) {
        color = RGBA.fromInts(codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0);
        i += 4;
      }
      if (code === 38) style.fg = color;
      else style.bg = color;
    }
  }
  return style;
}
