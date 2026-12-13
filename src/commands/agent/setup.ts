import { realpathSync } from "node:fs";
import { version } from "../../../package.json";
import { getConfig } from "../../config";
import template from "./setup.md" with { type: "text" };

export const MOD_NEEDS = "2.1.332";
export const SUMMARY_CALL = "command -v tms >/dev/null 2>&1 && tms agent summary >/dev/null 2>&1 || true";
export const STATUS_LINE = "set-option -g status-right '#{@tms_status}'";
export const NEXT_BINDING = "bind-key N run-shell 'tms next'";

const SEEN_HOOKS = ["client-session-changed", "session-window-changed", "window-pane-changed", "client-attached"];
const MARK_SEEN = "set-option -p @agent_seen 1";
const SEEN_HOOK = `if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' '${MARK_SEEN}'`;
const UNSEEN_DONE = "#{&&:#{session_attached},#{&&:#{==:#{@agent_state},done},#{!=:#{@agent_seen},1}}}";
const hookLines = (cmd: string) => SEEN_HOOKS.map((hook) => `set-hook -g '${hook}[86]' "${cmd}"`);

export const SEEN_HOOK_LINES = hookLines(SEEN_HOOK);
export const SUMMARY_HOOK_LINES = hookLines(`if -F '${UNSEEN_DONE}' '${MARK_SEEN} ; run-shell -b "${SUMMARY_CALL}"' "${SEEN_HOOK}"`.replaceAll('"', '\\"'));
export const seenHookLines = (statusBar: boolean): string[] => (statusBar ? SUMMARY_HOOK_LINES : SEEN_HOOK_LINES);

const STATUS_BAR_ON_NOTE = `- The status bar is on (statusBar.enabled), so these lines also keep its summary fresh: when a
  switch shows a finished pane the user hasn't seen, they start \`tms agent summary\` in the
  background, guarded so a server without tms shows no error. Every other switch runs plain tmux
  commands and starts no process.`;

export function instructions(statusBar = false): string {
  const vars: Record<string, string> = {
    "{{VERSION}}": version,
    "{{MOD_NEEDS}}": MOD_NEEDS,
    "{{SEEN_HOOK_LINES}}": seenHookLines(statusBar).map((l) => `    ${l}`).join("\n"),
    "{{STATUS_BAR_NOTE}}": statusBar ? STATUS_BAR_ON_NOTE : "- They are plain tmux commands and start no process.",
    "{{NEXT_BINDING}}": NEXT_BINDING,
    "{{STATUS_LINE}}": STATUS_LINE,
    "{{GUARDED_RUNNING}}": "command -v tms >/dev/null 2>&1 && tms agent status running --source <harness> || true",
  };
  return Object.entries(vars).reduce((text, [k, v]) => text.replaceAll(k, v), template);
}

export function setup(): void {
  const found = Bun.which("tms");
  const problem = !found
    ? "`tms` isn't on PATH, so hooks calling it would do nothing. Don't wire anything yet: ask the user to install it (`bun run link` in the tms repo) and run this again."
    : Bun.main.includes("$bunfs") && realpathSync(found) !== realpathSync(process.execPath)
      ? `\`tms\` on PATH is ${found}, not this binary (${process.execPath}). It may be a different program. Don't wire anything yet: ask the user which \`tms\` hooks should call.`
      : null;
  if (problem) console.log(`STOP: ${problem}\n`);
  console.log(instructions(getConfig().config.statusBar.enabled));
}
