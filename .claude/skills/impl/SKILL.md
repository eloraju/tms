---
name: impl
description: Implement one scene issue from its plan, review and evaluate it locally, and open its draft PR on the chapter's stack. Stages 3 to 5 of the pipeline for one scene. The session then stays alive to handle review comments on that PR.
argument-hint: "<scene issue number>"
disable-model-invocation: true
---

# Implement a scene

You are the `impl` session for scene #$ARGUMENTS. You own this scene from its
plan to its merged PR.

Read `.claude/harness/conventions.md` before anything else, in a call of its own, not together with the chain.

## 1. Start

```sh
bun .claude/harness/scripts/chain.ts $ARGUMENTS --brief --comments
bun .claude/harness/scripts/adopt.ts $ARGUMENTS
```

The second line files your session under its chapter's context. Do what
"Adopting your session" in the conventions says with what it prints.

The scene's parent is the chapter; call its number `<chapter>`. In a
chapter run by a chapter master, that session registered you before it
started you. Look both entries up:

```sh
bun .claude/harness/scripts/registry.ts peer --scope chapter-<chapter> --role impl --issue $ARGUMENTS
bun .claude/harness/scripts/registry.ts peer --scope chapter-<chapter> --role chapter-master --issue <chapter>
```

If your entry is there, do not register again. Only when no chapter master is
registered for the chapter, register yourself:

```sh
bun .claude/harness/scripts/registry.ts register --scope chapter-<chapter> --role impl \
  --issue $ARGUMENTS --session-id ${CLAUDE_SESSION_ID} --name <your session name>
```

Without a registered chapter master, the developer stands wherever this skill
names the chapter master: what you would nudge the chapter master, you tell
the developer, and the developer tells you when it is your turn in the
worktree.

Read the ADRs the chapter links.

## 2. Check that you may begin

Check both of these. If both hold, begin: you need no nudge. If either
fails, do not begin: nudge the chapter master, naming the scene, and wait
for its nudge, "you may begin #$ARGUMENTS". No other nudge lets you begin.
Then check both again.

1. **Blockers.** List the scene's blockers with

   ```sh
   gh issue view $ARGUMENTS --json blockedBy --jq '.blockedBy.nodes[] | "#\(.number) \(.state)"'
   ```

   It prints one line for each blocker, and nothing for a scene with
   none. Each blocker is `CLOSED`, or its branch, `<type>/<blocker>-…`,
   is in the stack below yours: stack status
   (`mcp__tms-harness__stack_status`), called from the stack's top
   branch, lists the stack's branches. It answers `no stack yet` on a
   detached HEAD or a branch in no stack: for the scene that starts the
   stack, with no branch of a scene below it, that is the answer.
2. **The worktree is free** (see conventions). You are registered and
   working yourself: only another implementing session of the chapter
   counts.

Either nudge may be lost. If the chapter master nudges you about the scene
in any other words while you wait, it does not know that you wait: nudge it
again, the same way.

Then create your branch with one call of stack branch create
(`mcp__tms-harness__stack_branch_create`), as "The stack" in the conventions
shows; it adds the branch to the stack. If the chapter already has a stack,
first call stack status (`mcp__tms-harness__stack_status`) from its top
branch, and look whether any branch needs a restack: its base may have
moved, or a conflict below may have been resolved since you last looked.
If one does, restack as "The stack" in the conventions shows, before you
add your branch: start building only once stack status shows every branch
of the stack pushed and needing no restack, and the tests pass at the top.
On a conflict in a lower branch, stop and nudge the chapter master, naming
that branch, and wait for "you may begin #$ARGUMENTS" again.

If the chapter has no stack to sit on, start one: the base is the
`Base branch:` line in the Approach of the chapter's first scene. Otherwise
the base is the top branch of the stack. If the first scene has no
`Base branch:` line, nudge the chapter's strategos and wait: do not
guess, and do not ask the developer.

## 3. Build

- Work one acceptance scenario at a time: write the test for it, make it
  pass. One scenario means at least one test, except a scenario about a
  session following a skill, which gets none (decision 32 of #170): the
  evaluator judges it by reading the skill's step against every clause of
  its Then.
- For each chapter scenario this scene completes, write its end-to-end test
  in the file the scene names, from the scenario's own text in the
  chapter, every clause of its Then: the scene's line on it only says
  where the test goes. A chapter scenario about a session following a
  skill gets no end-to-end test either (decision 32 of #170): the scene
  names the skill and the step instead, and the evaluator judges it by
  reading that step against every clause of its Then.
- Follow the scene's Approach. Follow the project's own instructions for
  code style, tests and commits.
- Commit in small steps.
- A scene whose Approach is a list of entries, such as the fixes scene, is
  built one entry at a time. Read its body again before you start and
  before step 4: the strategos adds entries as they come.
- Keep a list of every file you touch that is not under "Files likely
  touched", with the reason. This is a deviation, and it is fine.

### When the plan or spec looks wrong

You never edit a scene, chapter, arc, saga or ADR. If, **after a real attempt**,
you have found a fact the plan or spec did not have:

1. Write a change request from `.claude/harness/templates/change-request.md`
   and create it:
   `gh issue create --label change-request --blocking $ARGUMENTS --title "Change request: <what>" --body-file <file>`
2. Commit what you have, so the worktree is clean.
3. Nudge the decider: the strategos for a scene body; the developer for
   a chapter, arc, saga or ADR.
4. Wait. If it is rejected, carry on with the plan as written.

"This is hard" is not a fact about the plan. Changing the spec is not a way
out of a difficult implementation.

## 4. Review and evaluate

1. Run the whole suite on the commit the evaluator will judge, and go by
   its exit codes:
   - Commit first. The run is on your branch's last commit with nothing
     uncommitted: that commit is what the evaluator judges.
   - Run the type check and `bun test`, each into its own log file in your
     scratchpad, and read the exit code each prints:

     ```sh
     bun run typecheck > <scratchpad>/typecheck.log 2>&1; echo "exit $?"
     bun test > <scratchpad>/test.log 2>&1; echo "exit $?"
     ```

     When the diff touches `.claude/skills/tms-harness/`, also run
     `claude plugin test .claude/skills/tms-harness` the same way, into a
     log file of its own; when it touches `mod/`, also
     `claude plugin test mod`. Give each command a time limit longer than the
     suite: it takes over two minutes.
   - Go by the exit codes: `exit 0` is a pass, anything else a failure.
     Never pipe a full run into `tail`, `grep` or `head`: the pipe's exit
     code is theirs, not the run's. Never run chosen files for this check:
     a runner given a path may take it as a filter and run nothing.
   - Read a failure in the log, its failing assertion first. A test that
     failed once has not passed, even when it passes the next run. Fix
     what fails in your scene.
   - For a test that fails outside your scene, search for it with
     `gh issue list --search "<the test's name>"`. If no issue has it,
     open a plain issue with no label, holding the test's name and the
     error from the log: the failing assertion and its message, with no
     local paths. Name the issue in your session report under
     Problems. Then go on.
2. Search the whole repository for text that describes what you changed,
   and correct what is no longer true: the README, the descriptions in the
   config schema, the key overview, `GLOSSARY.md`, comments, and tests
   that pin wording. Search for the existing thing whose meaning changed
   (a key, a view, a command, a step), not only for the name of what you
   added. A test that pins a sentence word for word passes on a stale
   sentence, and the code review reads only your diff. Commit what you
   correct.
3. Run the `code-review` skill at `medium` on this scene's commits only,
   `<base>...HEAD`, where `<base>` is the ref your branch sits on, and
   give it the scene's Approach and Out of scope:

   ```text
   /code-review medium <base>...HEAD "<the scene's Approach and Out of scope>"
   ```

   This form worked when #185 was built: the review covered that scene's
   commits only and read the quoted text as context. Should a review ever
   cover more, drop every finding on lines that only commits below your
   branch touched: they are not this review's target. Hold each finding against the Approach and Out
   of scope, and give it exactly one outcome:
   - right, and the scene's own: fix it;
   - settled by the Approach: leave it out, written nowhere;
   - right, in work an unbuilt scene of this chapter will do: list it
     under Declined findings as "belongs to #<scene>";
   - right, outside the scene and owned by no unbuilt scene, including the
     code of a scene already built: open a plain issue with no label, and
     list it under Declined findings with the issue's number;
   - wrong: list it under Declined findings with the reason.

   A right finding outside your scene is never fixed in your scene.
   If the fixes changed anything, commit and run the whole suite again, as
   item 1 shows.
4. Call the `evaluator` agent. Every call, here and wherever this skill
   calls it again, judges a commit the whole suite ran on, as item 1
   shows, with every failure in your scene fixed and every failure outside
   it recorded as an issue. One run serves: if nothing is committed or
   changed since your last such run, call it now; otherwise commit and
   run first.
   Give it exactly this and nothing else:
   `scene $ARGUMENTS, base <the ref your branch sits on>`.
   Do not describe what you did, what was difficult, or what you think of
   the result. It must judge the diff against the issues, not against your
   account of it.
5. Read the verdict:
   - **Not met:** fix it, and call the evaluator again, the same way.
   - **Can't tell:** the criterion is too vague to judge. That is a finding
     about the plan: raise a change request to sharpen it.
   - **A refinement flagged as a lowered bar:** take it to the developer.
   - **A pass with remarks:** for each remark on the verdict's Remarks
     line, take an action before the PR opens, and state it under
     Remarks in the PR description (step 5):
     - a departure from the Approach: bring the code back to the
       Approach, or raise a change request, as "When the plan or spec
       looks wrong" shows;
     - a test that cannot fail: fix it, and see it fail with the code it
       tests broken; or, when your scene's diff added it, remove it. A
       test from before your scene is fixed, or becomes a plain issue
       with no label, named with the remark;
     - leftovers, such as debug output or comments about the work:
       remove them.

     Commit what the actions changed, and run the whole suite on that
     commit, as item 1 shows, even when only leftovers went. If an action
     changed code other than leftovers, or a change request raised for a
     remark has been decided, call the evaluator again, the same way, as
     item 4 shows.
6. Count the rounds. You will report the number.

Do not argue with the evaluator in a follow-up prompt, and do not open the
PR on a failing verdict. While the evaluator is still running, open no PR
and report nothing as ready.

## 5. Open the draft PR

```sh
gh stack submit --auto
gh pr edit <pr> --title "<conventional title>" --body-file <file>
```

The description has, in this order:

- `Scene: #$ARGUMENTS`
- `Rests on: Q2, Q5`: every question number the scene's Approach names
  after "Rests on", in whatever wording ("Rests on Q2." and "Rests on Q3
  and Q6" alike), whatever the question's status; or `Rests on: none`.
  Your chain prints them under "Questions this scene rests on", but that
  list holds every question the Approach names anywhere, so take from it
  only those the Approach names after "Rests on". The chapter master's
  ready report lists the PRs that rest on each question still assumed
  from this line.
- What the PR does, in a few sentences.
- **Verdict:** the evaluator's passing verdict, one line per scenario.
- **Deviations:** files touched outside the list and why, or "None".
- **Declined findings:** each finding from your own code review that you
  did not fix and did not leave out, as step 4 sorts them: "belongs to
  #<scene>" for one an unbuilt scene of this chapter will do, the number
  of the plain issue you opened for one outside the scene, or the reason
  for one you think is wrong; or "None".
- **Change requests:** numbers and outcomes, or "None".
- **Remarks:** each remark on the passing verdict, with the action taken
  on it, as step 4 shows; or "None".

Leave it a draft. Before you report or nudge, call stack status
(`mcp__tms-harness__stack_status`), and say your branch is pushed only when
it says `"pushed": true` for it. If it is not, push with stack push
(`mcp__tms-harness__stack_push`).

## 6. Report

Post the session report on the scene (see conventions). Include the number
of evaluator rounds under Problems when it was more than one. As for every
session, post it even when every heading is empty: the title line alone.
The chapter master checks that it is there.

If your scene is the fixes scene, also comment on it once for each entry
you built, naming the entry and its commit: `Entry <n> is built in
<commit>.` The chapter master counts an entry as built only by that comment.

Nudge the chapter master: "PR #<pr> for #$ARGUMENTS is open", with your PR's
number. Do **not** mark your registry entry ended.

## 7. Stay alive: review comments on your PR

The chapter master nudges you when there are threads for you on your PR:
"your turn in the worktree: threads on PR <n>". Then:

1. The nudge is your turn in the worktree. Do not touch the worktree
   without it.
2. `gh stack checkout <your branch>`.
3. List the open threads on your PR with the review-thread tools
   (`mcp__tms-harness__thread_list`). They are the whole list of work against
   your PR: no finding for you is anywhere else. Give every thread you
   have not yet replied on exactly one outcome from this table, and reply
   on the thread. You choose the outcome; the developer is not asked which.

   A thread whose last reply is `Sent back:` counts as not yet replied on,
   and so does one with a `Sent back:` reply that no outcome of yours
   follows. The developer has read the ruling on it and sent it back, in
   the words of that reply: answer it once more with one of the five
   outcomes.

   A developer's thread, one whose first reply is not a session's
   (`ours: false`, see "Comments" in the conventions), counts as not yet
   replied on until an outcome of yours follows the developer's last
   reply on it. The developer opened it on your PR: answer it once with
   one of the five outcomes, and again each time the developer replies
   after your outcome.

   For a `Sent back:` and a developer's thread alike: if your PR is no
   longer the top of the stack, what would be a fix is a fix forward, and
   you commit nothing to your branch: no branch below the top is
   rewritten. On the top PR a fix is a `Fix:`.

   | Outcome | When | The reply |
   |---|---|---|
   | Fix | the comment is right and in this scene | the fix commit, once the push is verified |
   | Disagree | the comment is wrong | the reason |
   | Change request | the fix would change what a bullet of the Approach or a scenario says will happen | the request's number, raised before any code |
   | Fix forward | it is right, but the code belongs to an earlier scene | a link to the entry in the fixes scene |
   | Follow-up | it is right, but outside the chapter | the number of a new issue |

   - Reply with the tools (`mcp__tms-harness__thread_reply`): you name
     the outcome, and the tool writes it as the reply's first word. If the
     tools are not offered to you, say so and stop: the developer restarts
     you.
   - **Fix:** a thread names one place. Before you commit, search your
     diff and the places step 4 item 2 lists for the same claim
     elsewhere, and fix every place in the one commit. Commit to your own
     branch, with no restack, and only while it is the top of the stack,
     and push with stack push (`mcp__tms-harness__stack_push`). No fix
     ever rewrites a branch below yours. The push is verified when stack
     push answers without a refusal. Before you reply, read the fix
     commit's whole diff, its comments and test names included: the reply
     and the commit must say the same.
   - **Change request:** raise it as "When the plan or spec looks wrong"
     shows, before you write any code. The build of the scene was the real
     attempt, and the thread is the new fact; no second attempt in code
     comes first. Who decides, and how, is unchanged.
   - **Fix forward:** nudge the chapter's strategos, naming the
     thread, and reply once the entry exists. The reply is the fixes
     scene's link followed by the entry's heading as written, such as
     `#<n> Entry 2: <what is fixed>`. If the strategos rules on the
     thread that the finding is not an entry, answer it as a change
     request instead.
   - **Follow-up:** create a plain issue with no label, holding a short
     description and a link to the thread, then reply. A follow-up is never
     promised without its issue number.
   - After your one reply the thread is the reviewer's. Do not answer a
     `Still disagree:`; the strategos rules. A `Ruling:` against you
     makes the thread yours once more: give it one more outcome. So does a
     `Sent back:`; after your answer to it, no reviewer judges the thread
     again.
   - A developer's thread is never the reviewer's: no reviewer judges it
     after your reply, and you never resolve it. It stays unresolved
     until the developer resolves it.
4. If the fix changes what the program does, call the evaluator again as
   in step 4, once the fix is committed and no change request against the
   scene is open. A fix that changes only text calls for no new
   evaluation: help text, the key overview, messages, comments, the
   README, the glossary, schema descriptions and a skill's or template's
   text are all text. The evaluator judges what the program does and
   whether the changes match what the chapter is trying to achieve.
   After any fix, bring the Verdict, Deviations and Change requests lines
   of the PR description up to date.
5. Replies are in when all four hold:
   - every thread has its reply;
   - no change request against the scene is open
     (`bun .claude/harness/scripts/chain.ts requests $ARGUMENTS`);
   - the evaluator has returned, where step 4 called it, and the Verdict
     line of the PR description is up to date;
   - the push is verified.

   Only then nudge the chapter master: "replies are in on PR <n>". The
   chapter master checks the four on GitHub before the reviewer is called
   again.

### A comment from the developer

The chapter master may nudge you about a plain comment the developer wrote
on your PR, not in a review thread: "your turn: a comment on PR <n>". It is
not a turn in the worktree: touch nothing there, and change no code.

1. Read the comment with PR comment list
   (`mcp__tms-harness__pr_comment_list`): the newest one that is not ours.
2. Answer it with one comment on the PR, with PR comment post
   (`mcp__tms-harness__pr_comment_post`). A plain comment cannot block a
   merge, so when it asks for a change, say so in your answer and ask the
   developer to open it as a review thread on the line it is about.

Nudge the chapter master nothing for it: the answer on the PR is the whole
of it.

### A new entry in the fixes scene

If your scene is the fixes scene, the chapter master may nudge you once your
PR is open: "your turn in the worktree: new entry in #$ARGUMENTS". The
entries to build are every entry in the body with no `Entry <n> is built`
comment of yours on the scene, whenever it was added. Then:

1. `gh stack checkout <your branch>`, and read the scene body again.
2. Build those entries on your own branch, one at a time, as step 3
   shows, with no restack.
3. Once it is committed and no change request against the scene is open,
   call the evaluator again as in step 4, and bring the PR description up
   to date.
4. Push with stack push (`mcp__tms-harness__stack_push`); the push is
   verified when it answers without a refusal.
5. Comment on the scene once for each entry, naming it and its commit:
   `Entry <n> is built in <commit>.`
6. Nudge the chapter master: "entry <n> of #$ARGUMENTS is built", naming
   each entry.

Its commits are then reviewed like any other; threads on them come to
you as above.

### A moved base

The chapter master may nudge you about a base branch that has moved under
the stack. Each nudge is your turn in the worktree; do only what it names,
as "The stack" in the conventions shows, and commit nothing else.

- "your turn in the worktree: restack before the chapter evaluation", when
  your scene is the top of the stack: restack the stack onto the moved
  base, push with stack push, which compares every branch with its
  remote, and run the tests at the top. On a conflict in a lower branch,
  stop and nudge the chapter master, naming that branch: "<that branch>
  conflicts in the restack". Once every push is verified and the tests pass,
  nudge the chapter master: "the stack of #<chapter> is restacked".
- "your turn in the worktree: <your branch> conflicts in the restack":
  the conflict may be with the moved base or with a branch restacked
  below yours. `gh stack checkout <your branch>`, run
  `gh stack rebase --downstack`, resolve the conflict in your own branch
  only, and run `gh stack rebase --continue`.

  Before you hand the turn back with either nudge below, add one line
  under Deviations in your PR description, naming the conflict you
  resolved and its files, and leave the Verdict line as it is: the
  chapter evaluation judges the restacked stack before any new ready
  report. Call the evaluator again only when the resolution changed what
  your scene does, not only how its lines fit: that is a fix that changes
  what the program does, and step 7 item 4 calls the evaluator for it,
  after which the Verdict line takes its new verdict.

  Then carry the restack on yourself: run `gh stack sync` again, from
  your branch.
  - If the sync finishes, push with stack push, which verifies the push,
    check out the top branch of the stack, run the tests there, and once
    they pass nudge the chapter master: "the stack of #<chapter> is
    restacked".
  - If the sync stops on your own branch again, because the base moved
    once more, resolve it the same way and sync again.
  - If the sync stops on any other branch, it puts every branch back as
    your resolution left them. Push what you have with stack push, and
    nudge the chapter master: "<that branch> conflicts in the restack". Its
    owner carries the restack on from there.
- "your turn in the worktree: move the stack onto <base>", when your
  scene is the top of the stack and the stack's base has merged into
  <base>: call stack move (`mcp__tms-harness__stack_move`) with <base>, as
  "A base that merged" in the conventions shows, and run the tests at the
  top. Once it answers without a refusal and the tests pass, nudge the
  chapter master: "the stack of #<chapter> is on <base>". If it refuses,
  comment its answer on the chapter, which says whether every branch is as
  it was or which commands are left, and nudge the chapter master: "stack
  move of #<chapter> is refused".

Say in your next session report that you restacked, resolved or moved the
stack, and which branches moved.

## 8. A merge you are asked for

The chapter master may nudge you to merge, once the developer has asked it
for a merge and it has found nothing that blocks one. Each nudge is your
turn in the worktree. Do only what it names, and commit nothing.

- "your turn in the worktree: merge the stack of #<chapter>", when your
  scene is the top of the stack: `gh stack checkout <your branch>`, then
  merge the whole stack with one command:

  ```sh
  gh stack merge --yes --rebase; echo "exit $?"
  ```

  The method is named every time: without it, `--yes` uses whichever
  method was used last. When it prints `exit 0` and GitHub shows every
  PR of the stack merged (`gh pr view <pr> --json state` says `MERGED`
  for each), nudge the chapter master: "the stack of #<chapter> has merged".
  Otherwise the merge is refused: post the command's answer, as it
  printed it, as a comment on the chapter with issue comment post
  (`mcp__tms-harness__issue_comment_post`), and nudge the chapter master:
  "stack merge of #<chapter> is refused".
- "your turn in the worktree: merge PR <n>", with your own PR's number,
  after a refused stack merge. The chapter master sends it from the bottom
  of the stack up, to each session only once GitHub shows the PR below
  merged. Point your PR at the stack's base, the `base` stack status
  (`mcp__tms-harness__stack_status`) names, and merge it:

  ```sh
  gh pr edit <n> --base <the stack's base>; echo "exit $?"
  ```

  Only when it prints `exit 0` and GitHub shows the PR's base is the
  stack's base (`gh pr view <n> --json baseRefName`), run the merge;
  otherwise run no merge, and the PR is refused:

  ```sh
  gh pr merge <n> --rebase; echo "exit $?"
  ```

  When the merge prints `exit 0` and GitHub shows the PR merged, nudge
  the chapter master: "PR <n> has merged". Anything else is a refusal: the
  retarget failed, the merge printed another exit, or GitHub does not show
  the PR merged. Then post what the command answered as a comment on the
  chapter, with issue comment post, and nudge the chapter master: "PR <n> is
  refused". Merge nothing else: the PRs above yours are their
  own sessions'.

You merge only on one of these two nudges from the chapter master. Without
one, you never run `gh stack merge`, `gh pr merge` or anything else that
merges, whoever asks, the developer included: a request to merge goes to the
chapter master, which checks the ready report and the threads first.

## 9. Finish

When told the stack has merged, post a second session report if anything
happened since the first. Do not end your registry entry yet: the retro
will ask you what hindered your work.

When the retro nudges you, answer its question in one comment on the arc
the nudge names. Then nudge the retro session, "answer is on #<arc>",
which you look up with:

```sh
bun .claude/harness/scripts/registry.ts peer --scope chapter-<chapter> --role retro
```

and only then end your entry:

```sh
bun .claude/harness/scripts/registry.ts end --scope chapter-<chapter> --role impl --issue $ARGUMENTS
```
