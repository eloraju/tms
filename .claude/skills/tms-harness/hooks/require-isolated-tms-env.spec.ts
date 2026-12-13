import { describe, expect, test } from "bun:test";
import { refusal } from "./require-isolated-tms-env.ts";

const ISOLATED = "TMS_STATE_PATH=/tmp/s.db TMUX=/tmp/sock,0,0";

describe("a direct run without isolation", () => {
  test("is refused, naming the part and saying to set both on that same command", () => {
    const why = refusal("cd /tmp && tms list");

    expect(why).toBeDefined();
    expect(why).toContain("`tms list`");
    expect(why).toContain("TMS_STATE_PATH");
    expect(why).toContain("TMUX");
    expect(why).toContain("on that same command");
    expect(why).toContain("test/helpers/e2e.ts");
  });

  test("is refused wherever it stands among the parts", () => {
    for (const command of [
      "tms list",
      "tms",
      "echo hi; tms list",
      "false || tms list",
      "tms list | head",
      "echo hi\ntms list",
      "./dist/tms list",
      "/usr/local/bin/tms new x",
      "(tms list)",
    ]) {
      expect(refusal(command)).toBeDefined();
    }
  });

  test("with only one of the two set is refused", () => {
    expect(refusal("TMS_STATE_PATH=/tmp/s.db tms list")).toBeDefined();
    expect(refusal("TMUX=/tmp/sock,0,0 tms list")).toBeDefined();
    expect(refusal("env TMUX=/tmp/sock,0,0 tms list")).toBeDefined();
  });

  test("is refused in the one part that is not isolated", () => {
    const why = refusal(`${ISOLATED} tms list && tms kill x`);

    expect(why).toContain("`tms kill x`");
    expect(why).not.toContain("`tms list`");
  });
});

describe("what the review found hidden", () => {
  test("a run after a lone &, |&, in parentheses, after a keyword or a wrapper, or in a substitution is refused", () => {
    for (const command of [
      "true & tms list",
      "x |& tms list",
      "(cd /tmp && tms)",
      "{ tms list; }",
      "if tms list; then echo; fi",
      "while true; do tms list; done",
      "time tms list",
      "command tms list",
      "exec tms list",
      "nohup tms list",
      "timeout 5 tms list",
      "timeout -s KILL 5 tms list",
      "echo $(tms list)",
      'echo "$(tms list)"',
      "echo `tms list`",
      "echo $(echo $(tms list))",
    ]) {
      expect(refusal(command)).toBeDefined();
    }
  });

  test("env -i or env -u after the assignments takes them away", () => {
    expect(refusal(`${ISOLATED} env -i tms list`)).toBeDefined();
    expect(refusal(`${ISOLATED} env - tms list`)).toBeDefined();
    expect(refusal(`${ISOLATED} env -u TMUX tms list`)).toBeDefined();
    expect(refusal(`${ISOLATED} env -uTMUX tms list`)).toBeDefined();
    expect(refusal(`${ISOLATED} env --unset=TMS_STATE_PATH tms list`)).toBeDefined();
  });

  test("a line continuation joins the words as bash does", () => {
    expect(refusal("TMS_STATE_PATH=/tmp/s.db \\\ntms list")).toBeDefined();
    expect(refusal(`TMS_STATE_PATH=/tmp/s.db \\\nTMUX=/tmp/sock,0,0 \\\ntms list`)).toBeUndefined();
  });

  test("an empty value, or the variable's own value, does not count", () => {
    expect(refusal("TMS_STATE_PATH= TMUX= tms list")).toBeDefined();
    expect(refusal("TMS_STATE_PATH=/tmp/s.db TMUX=$TMUX tms list")).toBeDefined();
    expect(refusal("TMS_STATE_PATH=${TMS_STATE_PATH}x TMUX=/tmp/sock,0,0 tms list")).toBeDefined();
  });

  test("a heredoc's body is not judged, and what follows it is", () => {
    expect(refusal("gh pr create --body-file - <<'EOF'\ntms list now works\nEOF")).toBeUndefined();
    expect(refusal("cat <<-EOF > x\n\ttms list\n\tEOF\necho done")).toBeUndefined();
    expect(refusal("cat <<EOF\ntms\nEOF\ntms list")).toBeDefined();
    expect(refusal("cat <<< 'x'\ntms list")).toBeDefined();
  });

  test("a heredoc's delimiter is read as bash reads it, quoted or escaped", () => {
    for (const opener of ["<<\\EOF", "<<E\"OF\"", "<<'E'OF", "<< EOF", "<<-\"EOF\""]) {
      expect(refusal(`cat ${opener}\nx\nEOF\ntms list`)).toBeDefined();
      expect(refusal(`cat ${opener}\ntms list\nEOF\necho done`)).toBeUndefined();
    }
  });

  test("command -v and command -V only look tms up", () => {
    expect(refusal("command -v tms")).toBeUndefined();
    expect(refusal("command -V tms")).toBeUndefined();
    expect(refusal("command -pv tms")).toBeUndefined();
    expect(refusal("command -p tms list")).toBeDefined();
  });

  test("redirections with & are not separators", () => {
    expect(refusal(`${ISOLATED} tms list 2>&1 | head`)).toBeUndefined();
    expect(refusal(`${ISOLATED} tms list &> /tmp/out`)).toBeUndefined();
  });

  test("a substitution in single quotes does not run", () => {
    expect(refusal("echo '$(tms list)'")).toBeUndefined();
  });
});

describe("a command substitution is read to its end", () => {
  test("tms in a heredoc's prose after a substitution is not refused", () => {
    expect(refusal('echo "$(echo a)"\ncat <<\'EOF\' > /tmp/notes.md\nRun `tms help` to see the commands.\nEOF')).toBeUndefined();
  });

  test("a real run after a substitution is refused, naming it", () => {
    expect(refusal('echo "$(echo a)"\ntms help')).toContain("`tms help`");
  });

  test("runs inside substitutions, nested parentheses included, are still seen", () => {
    expect(refusal('echo "$(tms list)"')).toContain("`tms list`");
    expect(refusal('echo "$( (cd /tmp && tms list) )"')).toContain("`tms list`");
    expect(refusal("echo $( (tms list) ) && echo done")).toContain("`tms list`");
  });
});

describe("an export earlier", () => {
  test("does not count", () => {
    expect(refusal("export TMS_STATE_PATH=/tmp/s.db TMUX=/tmp/sock,0,0; tms list")).toBeDefined();
    expect(refusal(`export TMS_STATE_PATH=/tmp/s.db && export TMUX=/tmp/sock,0,0 && tms list`)).toBeDefined();
  });

  test("set on another part does not count", () => {
    expect(refusal(`${ISOLATED} true && tms list`)).toBeDefined();
  });
});

describe("what passes", () => {
  test("an isolated run, and commands that are not a direct run", () => {
    for (const command of [
      `${ISOLATED} tms list`,
      "env TMS_STATE_PATH=/tmp/s.db TMUX=/tmp/sock,0,0 ./dist/tms list",
      "grep tms README.md",
      "bun test",
    ]) {
      expect(refusal(command)).toBeUndefined();
    }
  });

  test("an isolated run with quoted values and other assignments", () => {
    expect(refusal(`TMUX='/tmp/a b,0,0' FOO=1 TMS_STATE_PATH="/tmp/a b/s.db" tms list`)).toBeUndefined();
    expect(refusal(`env -i TMS_STATE_PATH=/tmp/s.db TMUX=/tmp/sock,0,0 tms list`)).toBeUndefined();
  });

  test("the source run, the tests, adopt and words that only contain tms", () => {
    for (const command of [
      "bun src/index.ts list",
      "bun test test/e2e",
      "bun .claude/harness/scripts/adopt.ts 244",
      "ls tms",
      "cat ./dist/tms.log",
      "tmsx list",
      "git commit -m 'stop tms list; from running'",
      'echo "a; tms list"',
      "which tms",
      "",
    ]) {
      expect(refusal(command)).toBeUndefined();
    }
  });
});
