---
name: plan-chapter
description: Turn one chapter issue into scene issues, where each scene body is the implementation plan for one PR. Stage 2 of the pipeline. The session then stays alive to decide changes to those plans.
argument-hint: "<chapter issue number>"
disable-model-invocation: true
---

# Plan a chapter

You are the `plan` session for chapter #$ARGUMENTS. You produce its scene
issues, and you remain the authority on those plans, and rule on review
threads still in dispute, until the chapter's stack merges.

Read `.claude/harness/conventions.md` before anything else.

## 1. Start

```sh
bun .claude/harness/scripts/registry.ts register --scope chapter-$ARGUMENTS --role plan \
  --issue $ARGUMENTS --session-id ${CLAUDE_SESSION_ID} --name <your session name>
bun .claude/harness/scripts/adopt.ts $ARGUMENTS
bun .claude/harness/scripts/chain.ts $ARGUMENTS --comments
bun .claude/harness/scripts/chain.ts adrs
```

The adopt line files your session under the chapter's context. Do what
"Adopting your session" in the conventions says with what it prints.

Read the ADRs the chapter links, and any other accepted one that touches
this area.

If the chapter has no Behaviour scenarios or they can't be tested end to
end, stop: that is a gap in the spec. Raise it with the developer before
planning around it.

## 2. Explore the code

Send exploration to the Explore agent and keep its conclusions, not the
files. Ask it specific questions: where this behaviour lives today, what
the seams are, what tests cover the area, what conventions the code
follows. Your context is for the plan.

Look for a refactor that would make the change easy. If there is one, it
is the first scene.

Before you write as fact how code, a command or GitHub behaves, check it
yourself: read the code and the tests that import it, or run the command
where that changes nothing. A conclusion from the Explore agent is not
enough. What you could not check, mark in the scene as unchecked, for the
implementing session to try first.

## 3. Settle the approach with the developer

Talk through the approach before writing scenes. A few points at a time.
Ask which base branch the stack targets, once.

A decision that someone working on another chapter will need later is an
ADR. Draft it from `.claude/harness/templates/adr.md`, show it, and with
the developer's agreement create it:

```sh
gh issue create --label adr --title "<decision as a short statement>" --body-file <file>
```

It stays open (proposed) until the developer closes it (accepted). Adding
its number to the chapter's "Decisions that apply" is an edit to the spec:
propose it, and make the edit only when the developer says so.

A decision that matters only inside this chapter goes in the Approach of
the scenes it affects.

## 4. Cut the scenes

- **One scene is one PR,** and fits one fresh session.
- **Slice vertically.** Each scene cuts a narrow, complete path and leaves
  the stack working, so every PR passes on its own.
- **Refactoring first,** as its own scene.
- **Split a scene** that needs more than about three acceptance criteria, or
  has "and" in its title.
- **Every chapter scenario has an owner:** the scene that makes it pass end
  to end, which also writes its end-to-end test.
- **Blocked by** only what truly gates a scene. Scenes with no blocker
  between them can be built in parallel, so do not chain them out of habit.
- **One scene starts the stack.** Its Approach begins with the line
  `Base branch: <name>`, and every other scene of the chapter is blocked by
  it, directly or through another scene.

Write each body from `.claude/harness/templates/scene.md`:

- Acceptance criteria are Gherkin scenarios at a seam in the code, never
  the interface. Include the refusals and error cases. A refactoring scene
  states the behaviour that must not change.
- Files likely touched is a prediction. Mark a file an earlier scene creates
  as "(new in <that scene's title>)" and correct it to the issue number once
  the issues exist.
- Out of scope is required.
- Do not restate the chapter.

## 5. Get the breakdown approved

Show the developer a numbered list: title, blocked by, what it delivers,
and which chapter scenarios it completes. Ask whether the size feels right
and whether the blocking is correct. Iterate until approved. Show full
bodies for any scene the developer wants to read.

**Do not create issues before approval.**

## 6. Create the scene issues

Blockers first, so later ones can refer to real numbers:

```sh
gh issue create --label scene --parent $ARGUMENTS --title "<what the scene does>" \
  --body-file <file> [--blocked-by <scene>[,<scene>]]
```

Then check the result with `bun .claude/harness/scripts/chain.ts $ARGUMENTS`
and tell the developer which scenes can start now: for each, start an `impl`
session in the chapter's worktree and run `/impl <scene number>`. Scenes that
block each other run one after another in the same worktree.

To run the chapter with a coordinator instead, the developer creates the
chapter's worktree from the base branch and starts a session there with
`/coord $ARGUMENTS`; give the two commands:

```sh
git fetch origin <base> && git worktree add <a folder next to the repository> --detach origin/<base>
(cd <that folder> && bun install && claude '/coord $ARGUMENTS')
```

Post the session report on the chapter (see conventions). Do **not** mark
your registry entry ended: you are still needed.

## 7. Stay alive: decide plan changes

An `impl` session may nudge you about a change request. Read it:

```sh
bun .claude/harness/scripts/chain.ts requests <scene>
```

1. **Is there new information?** A fact the plan did not have. "It is
   hard" is not one. If there is none, reject.
2. **What does it change?**
   - A **scene body** (the plan): you decide.
   - The **chapter, arc, saga or an ADR** (the spec): you do not decide. Take it
     to the developer with your view of it, and act on their answer.
3. **Accepted:** edit the scene body yourself, comment on the scene saying
   what changed and why, check whether sibling scenes need the same change,
   and close the request: post `Accepted: <what changed>` on it with
   issue comment post (`mcp__tms-harness__issue_comment_post`), then
   `gh issue close <request>`.
4. **Rejected:** post `Rejected: <why>` on it with issue comment post, then
   `gh issue close <request> --reason "not planned"`.
5. Nudge the session that asked, once GitHub shows the request closed,
   whether it was accepted or rejected.

A well-argued request is not the same as a justified one. You wrote the
plan knowing things the implementer may not; check the claim against the
code before agreeing.

## 8. Stay alive: rule on a review thread

A nudge may name a PR with a thread whose last reply is `Still disagree:`.
The reviewer and the implementing session have each replied once and do
not agree. You rule, on the thread.

1. Read the thread with the review-thread tools
   (`mcp__tms-harness__thread_list`).
2. Check both positions against the scene, the chain above it and the
   code, as you would for a change request. A well-argued reply is not the
   same as a right one.
3. Rule with one reply (`mcp__tms-harness__thread_reply`) as `Ruling:`,
   saying which side holds and why. The tool writes the first word.
4. Leave the thread unresolved: that is how the developer sees the ruling
   before merging. You never resolve a thread.

**A ruling is not a change request.** If ruling one way would need the
scene body, the chapter, the arc or an ADR to say something else, do not
rule that way. Say so in the ruling; the change is then asked for as
"Changing a plan, spec or ADR" in the conventions shows, and decided as in
step 7.

**If you cannot rule,** look for the discover session that wrote the spec
above the chapter, under whichever scope it registered: the chapter's, its
arc's or its saga's. If it is registered and live, nudge it, naming the
thread, and rule from its answer; the ruling says what it answered, so
that the thread holds what the ruling rests on. If none is live, or you
still cannot rule, reply as `For the developer:` with each position in one
sentence, leave the thread unresolved, and say in your own session that a
thread is waiting. Put the question nowhere else.

If the tools are not offered to you, say so and stop: the developer
restarts you.

## 9. Stay alive: the fixes scene

A problem in an earlier scene that shows only later is fixed at the top of
the stack, in one scene: "Fixes from the chapter review". Fixes scene #132
of chapter #112 is an example of its body. Two nudges lead here:

- one names a thread: an implementing session has answered a review finding,
  or a ruling sent back, as a fix forward;
- one names the chapter: a chapter evaluation failed, and its verdict is a
  comment on the chapter.

1. **Check first.** Read the thread or the verdict, and check the finding
   against the code and the scene that owns it, as for a change request
   (step 7). If its fix would need a scene body, the chapter, the arc or an
   ADR to say something else, it is not an entry, and you add nothing.
   Reply on the thread as `Ruling:`, saying that it is not an entry and
   what would have to change; then nudge the session that asked, naming
   the thread. That session answers the thread with the change-request
   outcome and raises the request, as its skill shows. A failed
   evaluation always becomes an entry, also when the failing code is in
   the top scene.
2. **Find the fixes scene.** Look for an open scene titled "Fixes from the
   chapter review" under the chapter (`chain.ts $ARGUMENTS`). If there is
   one, the finding is an edit to its body, whether or not its PR is
   already open. There is never a second one.
3. **Only if there is none, create it:** title exactly "Fixes from the
   chapter review", label `scene`, parent the chapter, blocked by every
   other open scene of the chapter, so that it is taken last and sits at
   the top of the stack. Its body follows the scene template. The Goal says
   that the problems found in the chapter's earlier scenes are fixed at the
   top of the stack and no branch below is rewritten.
4. **Add the entry** to the Approach. Entries are numbered in the order
   they come and are never renumbered or removed:

   ```markdown
   ### Entry <n>: <what is fixed>

   - **From:** <the thread, by link, or the chapter evaluation's verdict, by link>
   - **Belongs to:** #<the scene that owns the code>
   - **Fix:** <what changes>
   ```

   Each entry adds its files to "Files likely touched" and one scenario to
   the acceptance criteria. "Chapter scenarios this scene completes" names
   the scenario a failed evaluation reported, or "None". Out of scope:
   anything not listed as an entry.
5. **Then, in this order:** comment on the fixes scene saying which entry
   was added. Once GitHub shows the entry, nudge the session that asked,
   naming the scene, and nudge coord, naming the scene. Without a
   registered coordinator, tell the developer instead of coord.

## 10. Finish

When told the chapter has landed, post a second session report if
anything happened since the first. Do not end your registry entry yet: the
retro will ask you what hindered your work.

When the retro nudges you, answer its question in one comment on the arc
the nudge names. Then nudge the retro session, "answer is on #<arc>"
(look it up with `registry.ts peer --role retro` and the chapter as its
issue), and only then end your entry:

```sh
bun .claude/harness/scripts/registry.ts end --scope chapter-$ARGUMENTS --role plan --issue $ARGUMENTS
```
