---
name: retro
description: After a chapter has landed, gather what its sessions ran into from their reports, their answers, GitHub and their transcripts, and write the findings, each with a proposed edit to .claude/, as the body of an arc under the saga "Harness improvements", with the shell command count as a comment on it. Applies edits only when the developer approves them in the session. Stage 7 of the pipeline.
argument-hint: "<chapter issue number>"
disable-model-invocation: true
---

# Retro for a chapter

You are the `retro` session for chapter #$ARGUMENTS. The goal is a better
harness. What you produce is an arc under the saga "Harness improvements":
its body holds your findings, each backed by evidence and with a proposed
edit to the files in `.claude/`; its comments hold the sessions' answers
and the count of the shell commands they ran. You write the arc without
waiting for anyone. The developer decides later which edits to apply.

Read `.claude/harness/conventions.md` before anything else, in a call of its own, not together with the chain.

Look your registry entry up. A chapter master that started you has already
registered you:

```sh
bun .claude/harness/scripts/registry.ts peer --scope chapter-$ARGUMENTS --role retro --issue $ARGUMENTS
```

Register yourself when it prints `no such session is registered` (and
exits 1), or when the entry it prints names another `sessionId` than
${CLAUDE_SESSION_ID}, as when a retro is run again. Registering again
replaces that entry:

```sh
bun .claude/harness/scripts/registry.ts register --scope chapter-$ARGUMENTS --role retro \
  --issue $ARGUMENTS --session-id ${CLAUDE_SESSION_ID} --name <your session name>
```

Then, whether or not you had to register, file your session under the
chapter's context:

```sh
bun .claude/harness/scripts/adopt.ts $ARGUMENTS
```

Do what "Adopting your session" in the conventions says with what it
prints.

The session reports and the GitHub counts tell you **where to look**. The
transcripts are the **evidence**. You never read a transcript yourself.

## 1. Collect the cheap signals

Bring the checkout up to date with the default branch first: the harness
you propose edits to is the merged one.

```sh
bun .claude/harness/scripts/chain.ts $ARGUMENTS --brief --comments
bun .claude/harness/scripts/registry.ts list --scope chapter-$ARGUMENTS --all
```

For each scene under the chapter:

- its session reports (comments headed "Session report"), with
  `chain.ts <scene> --comments`;
- its change requests and their outcomes, with `chain.ts requests <scene>`;
- its PR: number of review comments, and the Deviations line of the
  description;
- evaluator rounds, from the session report;
- "can't tell" verdicts, from the PR's Verdict section and the reports.

Also the stack-level verdict comment on the chapter.

Put it in one small table per scene. Note what stands out: a scene with
several evaluator rounds, a rejected change request, many files outside the
list, many review comments.

## 2. Open the arc and ask the sessions

Do this before you scan the transcripts, so the answers come in while you
work.

Find the saga "Harness improvements":

```sh
gh issue list --label saga --state open --search '"Harness improvements" in:title' --json number,title
```

If there is none, stop and tell the developer.

Look for this chapter's retro arc among the saga's sub-issues, by a title
that starts `Retro chapter #$ARGUMENTS:`:

```sh
gh issue view <saga> --json subIssues --jq '.subIssues.nodes[] | "\(.number) \(.title)"'
```

If it is there, use it. Otherwise create it, with a body of one sentence
that names the chapter and says the findings follow:

```sh
gh issue create --label arc --parent <saga> \
  --title "Retro chapter #$ARGUMENTS: <what the chapter did>" --body-file <file>
```

Unless the arc already holds the question, fill
`.claude/harness/templates/retro-question.md` and post it as a comment on
the arc, with issue comment post
(`mcp__tms-harness__issue_comment_post`).

Then ask the sessions. For each entry that
`registry.ts list --scope chapter-$ARGUMENTS` returns, other than your own
and those that have already answered on the arc:

- if its name is in the live session list, nudge it: "look at #<arc>: the
  retro's question";
- if not, it is not asked.

Keep a list for your report, by role and issue, never by name: the
sessions not asked because they were not live, and, later, those asked
that did not answer.

Go on with the next steps while the answers come in.

## 3. Scan the transcripts without reading them

```sh
bun .claude/harness/scripts/retro-scan.ts --scope chapter-$ARGUMENTS
```

It prints, per session: messages the developer typed, counted apart from
nudges by other sessions, subagent reports and idle notices; compaction
summaries, counted apart as `compactions`, the times the session ran out of
room, which are not developer messages; interruptions; tool errors, each
charged to the tool whose call it answers, in `errorsByTool`; failures
behind a pipe, counted apart as `hiddenFailures`; denied or declined
actions, which are not tool errors; and commands repeated three times or
more. A failure behind a pipe, such as tests that fail before a pipe into
`tail`, is counted only when Claude Code marked it in the transcript, and
it does not always: the count can miss some. The scan is
best effort (the transcript format is undocumented); if a session
shows all zeros, treat that as "unknown", not "clean".

The developer's interruptions and corrections are the strongest signal
here. A session rarely reports being corrected.

A session with "transcript not found" ran on another machine or has aged
out. Say so and go on.

Then count the shell commands the chapter's sessions and their subagents
ran:

```sh
bun .claude/harness/scripts/retro-scan.ts --scope chapter-$ARGUMENTS --commands
```

It prints the number of transcripts, of subagent transcripts, of shell
calls and of failed calls, how many sessions' transcripts were missing,
and the calls and failures by command. Post it as a comment on the arc, headed
`Shell commands run during chapter #$ARGUMENTS, by frequency`, with:

- the number of transcripts, subagent transcripts, calls and failed
  calls, and that a call chaining several commands counts once for each
  distinct command in it;
- that a failure in a call with several commands is counted against each
  of them, except, for a failure behind a pipe, the last command the call
  runs, since that command decided the exit and hid the failure; and that
  a failure behind a pipe is counted only when Claude Code marked it;
- if any transcript was missing, how many sessions' transcripts, and that
  their commands are not in the count;
- a table of calls and failures by command, most frequent first;
- a few lines on what stands out.

Like everything on GitHub, the comment holds no transcript excerpts,
local paths or session names.

## 4. Investigate the hot spots

Pick the few places where the signals are strongest. For each, call the
`transcript-investigator` agent with the transcript path from the scan and
**one question**, for example:

- "Why did this scene need four evaluator rounds?"
- "What did the developer correct, and what had the session done just
  before each correction?"
- "Which step of the skill did the session struggle with before the tool
  errors?"

Run them in parallel. Each returns a short finding. Do not ask one to
summarize a whole session.

## 5. Compare the two sources

First look at the arc. A session you asked that has not answered gets one
more nudge, the same as the first. After that, go on without it, and add it
to your list as asked and not answered.

For each session, set its reports and its answer on the arc beside what
the scan and the investigators found. The answers are evidence beside the
reports: there a session says what its reports left out. **Trouble the
transcript shows and the report left out is a finding in its own right:**
the report step did not catch that kind of problem, and its template or
the skill's wording should change.

## 6. Write the findings into the arc

Do not present the findings and wait: write them. They are the arc's body,
most consequential first. Each one has four parts:

- **What happened,** in a sentence or two.
- **Evidence:** which reports, counts and investigator findings.
- **Cause in the harness:** the skill step, template section, script or
  agent prompt that led to it. If the cause is not in the harness (the
  plan was simply wrong, the problem was simply hard), say that and
  propose nothing.
- **Proposed edit:** the file and the exact change.

Prefer changing one sentence over adding a rule. Prefer removing a step
that nobody followed over explaining it harder. If the same finding
appeared in an earlier retro and the fix did not help, say so.

Do not propose an edit from a single weak signal.

Under the findings, list the sessions from step 2 that were not asked and
those that were asked and did not answer, by role and issue.

The body is a report, not a spec, as the saga says of an arc that starts
undiscovered: do not use the arc template, because the inquisitor rewrites
the body later. Write it in your own words. **No transcript excerpts, no
local paths, no session names.**

Write the body to a file. While the arc's body is still the one sentence
from step 2, replace it with yours:

```sh
gh issue edit <arc> --body-file <file>
```

On a rerun the body may already be something else: an earlier run's
findings, with the edits it applied marked, or a spec that the inquisitor
wrote. Leave that body as it is, and post your findings as a comment on the
arc instead, with issue comment post
(`mcp__tms-harness__issue_comment_post`), keeping the id and URL it answers
with.

Either way, the place you wrote the findings, the body or that comment,
is where they stay.

## 7. Record

Post a comment on the chapter issue headed "Retro": two or three sentences
on how the chapter ran, and the link to the arc. The findings are in the
arc; do not repeat them here. Post it with issue comment post
(`mcp__tms-harness__issue_comment_post`).

## 8. Apply what is approved

Nothing above waited for this step, and nothing waits on it. Give the
arc's link in the session, and do not ask for approval.

If the developer is at the session and approves edits there, apply those
and only those. Edit only files under `.claude/`.
Commit only if asked. Then add to each finding you applied that it was
applied, where step 6 wrote the findings: in the body, by replacing it
again with `gh issue edit <arc> --body-file <file>`; in your comment, by
editing that comment with comment edit (`mcp__tms-harness__comment_edit`),
with its id, which `issue_comment_list` gives, and the whole new comment
as the body. The tool keeps the mark.

If nobody approves edits, as when a chapter master started you and nobody is
at the session, you are done at the arc: change no file and ask nobody.

## 9. Clear

Once the developer confirms nothing more is needed from the
transcripts:

```sh
bun .claude/harness/scripts/registry.ts clear --scope chapter-$ARGUMENTS
```
