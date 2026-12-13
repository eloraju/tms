import type { ScrollBoxRenderable, StyledText } from "@opentui/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Config } from "../config";
import * as tmux from "../tmux";
import { errorMessage } from "../utils";
import { ansiToStyled } from "./ansi";
import { useConfig, type Data } from "./derive";
import { helpSections } from "./help";

export type PreviewState =
  | { name: string; status: "ok"; windows: tmux.PreviewWindow[]; content: StyledText }
  | { name: string; status: "error"; error: string };

export function usePreview(name: string | null, data: Data, options: Config["preview"], shown: boolean): PreviewState | null {
  const [state, setState] = useState<PreviewState | null>(null);
  const cache = useRef(new Map<string, PreviewState>());
  useEffect(() => cache.current.clear(), [data, shown]);

  useEffect(() => {
    if (!name) return;
    const cached = cache.current.get(name);
    if (cached) return setState(cached);
    let cancelled = false;
    const timer = setTimeout(async () => {
      let next: PreviewState;
      try {
        const p = await tmux.preview(name, options.historyLines);
        next = { name, status: "ok", windows: p.windows, content: ansiToStyled(p.content) };
      } catch (e) {
        next = { name, status: "error", error: errorMessage(e) };
      }
      if (cancelled) return;
      cache.current.set(name, next);
      setState(next);
    }, options.debounceMs);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [name, data, options]);

  return name && state?.name === name ? state : null;
}

export function PreviewPane({
  name, preview, scrollRef,
}: {
  name: string | null; preview: PreviewState | null; scrollRef: React.RefObject<ScrollBoxRenderable | null>;
}) {
  const { theme } = useConfig();
  return (
    <box flexGrow={1} border borderColor={theme.border} title={name ? ` ${name} ` : " preview "} titleColor={theme.accent} flexDirection="column" overflow="hidden" paddingLeft={1}>
      {preview?.status === "error" ? <text fg={theme.error}>{preview.error}</text> : null}
      {preview?.status === "ok" ? (
        <>
          {preview.windows.map((w) => (
            <text key={w.label} wrapMode="none" truncate>
              <span fg={w.active ? theme.accent : theme.dim}>{w.active ? "* " : "  "}</span>
              {w.active ? <strong>{w.label}</strong> : w.label}
              <span fg={theme.dim}>{`  ${w.path}`}</span>
            </text>
          ))}
          <box height={1} border={["bottom"]} borderColor={theme.border} />
          <scrollbox key={preview.name} ref={scrollRef} flexGrow={1} stickyScroll stickyStart="bottom">
            <text content={preview.content} wrapMode="none" />
          </scrollbox>
        </>
      ) : null}
    </box>
  );
}

const HELP_WIDTH = 72;
const HELP_KEY_WIDTH = 22;

export function HelpOverlay({ width, height, scrollRef }: { width: number; height: number; scrollRef: React.RefObject<ScrollBoxRenderable | null> }) {
  const config = useConfig();
  const { theme } = config;
  const sections = useMemo(() => helpSections(config), [config]);
  const keyWidth = Math.min(Math.max(...sections.flatMap((s) => s.entries.map((e) => e.keys.join(" ").length))), HELP_KEY_WIDTH);
  const lines = sections.reduce((n, s) => n + 1 + s.entries.length, sections.length - 1);
  const boxWidth = Math.min(width, HELP_WIDTH);
  const boxHeight = Math.min(height, lines + 2);
  return (
    <box
      position="absolute" left={Math.floor((width - boxWidth) / 2)} top={Math.floor((height - boxHeight) / 2)}
      width={boxWidth} height={boxHeight} zIndex={1} border borderColor={theme.border} backgroundColor={theme.selectedBg}
      title=" keys " titleColor={theme.accent} paddingLeft={1} paddingRight={1} overflow="hidden"
    >
      <scrollbox ref={scrollRef} flexGrow={1}>
        {sections.map((section, i) => (
          <box key={section.title} flexDirection="column" marginTop={i ? 1 : 0}>
            <text fg={theme.accent} wrapMode="none" truncate><strong>{section.title}</strong></text>
            {section.entries.map((entry) => (
              <text key={entry.label} wrapMode="none" truncate>
                <span fg={theme.match}>{entry.keys.join(" ").padEnd(keyWidth)}</span>
                <span fg={theme.dim}>{"  "}</span>
                {entry.label}
              </text>
            ))}
          </box>
        ))}
      </scrollbox>
    </box>
  );
}
