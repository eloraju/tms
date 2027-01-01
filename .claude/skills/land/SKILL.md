---
name: land
description: After a chapter's stack has merged, close its scene issues, then the chapter, then the arc when nothing under it is left open. Stage 6 of the pipeline.
argument-hint: "<chapter issue number>"
disable-model-invocation: true
---

# Land a chapter

The stack for chapter #$ARGUMENTS has merged. Record that on GitHub. This
stage records progress only: it changes no issue body.

Read `.claude/harness/conventions.md` before anything else, in a call of its own, not together with the chain.

GitHub closes a scene by itself when its linked PR merges into the
default branch. A PR that merges into any other branch, such as the branch
below it in the stack, closes nothing. So some scenes may already be
closed: closing is only for what is still open.

## 1. Check what merged

```sh
bun .claude/harness/scripts/adopt.ts $ARGUMENTS
bun .claude/harness/scripts/chain.ts $ARGUMENTS --brief
gh pr list --state merged --search '"Scene: #<scene>" in:body' --json number,title,mergedAt,baseRefName
```

The first line files the session you run in under the chapter's context.
Do what "Adopting your session" in the conventions says with what it
prints. An adopt moves a session out of the context it was in, so run
this stage in a session of its own, or in one of the chapter's sessions,
which is already a member of the same context and stays there.

Run the third command once per scene under the chapter: it finds the PR
whose description names that scene. Confirm each match by reading the
`Scene: #N` line in `gh pr view <pr> --json body,state,mergedAt`.

A scene is **merged** only when both hold:

- its PR is merged, and
- that PR's merge commit is in the fetched base branch of the stack:

  ```sh
  git fetch origin <base>
  gh pr view <pr> --json mergeCommit --jq .mergeCommit.oid
  git merge-base --is-ancestor <merge commit> origin/<base> && echo arrived
  ```

The base is the `Base branch:` line in the Approach of the chapter's first
scene, unless the stack was moved onto another branch after the stack
below it merged (the chapter master's "The base has merged"). Then the base
is the branch it was moved onto, which the first scene's PR, the bottom of
the stack, names as its own base:

```sh
gh pr view <the first scene's pr> --json baseRefName --jq .baseRefName
```

A PR in the middle of a stack shows as merged into the branch below
it, so its base alone says nothing about whether its change arrived.

A scene that fails either half is not merged, and so is one you cannot
match to a merged PR: do not guess. List it for the developer, and do not
close it.

A scene GitHub has already closed is not an error. Check it the same way:
if it is merged, there is nothing left to close for it.

## 2. Close, from the bottom up

1. **Scenes** that are merged (step 1) and still open:
   post `Merged in #<pr>.` on it with issue comment post
   (`mcp__tms-harness__issue_comment_post`), then `gh issue close <scene>`.
2. **Change requests** against those scenes that are still open: do not
   close them. List them for the developer; an open request after merge
   means something was left undecided.
3. **The chapter,** only if every scene under it is now closed:
   post `All scenes merged.` on it with issue comment post, then
   `gh issue close $ARGUMENTS`.
4. **The arc,** only if every chapter under it is now closed. Check with
   `gh issue view <arc> --json subIssues`.
5. **A saga is never closed here.** It is a long-running goal, and the
   developer decides when it has been reached.

Never close an issue that has an open sub-issue.

## 3. Report

Tell the developer:

- what was closed,
- what was left open and why,
- that the strategos and the `impl` sessions for this chapter can now be
  told the stack has merged, so they post their final reports; they end
  only once they have answered the retro's question, so keep them open,
- that `/retro $ARGUMENTS` is the next step, and should run on this
  machine before the sessions' transcripts age out.

If this ran in a session of its own, post a session report on the chapter
(see conventions).
