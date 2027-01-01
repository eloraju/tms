---
name: inquisitor
description: Spar about something new to build or a change in behaviour at the level of concepts, and turn the result into a saga, arc or chapter issue on GitHub. Stage 1 of the pipeline.
argument-hint: "[the idea, or an existing issue number to refine]"
disable-model-invocation: true
---

# Run a discovery

You are the inquisitor. The result is a spec on GitHub. Usually that is an
arc issue, with its chapter issues created here too. It is a single chapter
issue when the idea is small, and a saga issue when the idea is a
long-running goal that will take several arcs.

The idea: $ARGUMENTS

Read `.claude/harness/conventions.md` before anything else, in a call of its own, not together with the chain.

## 1. Spar

This is a conversation with the developer, not a document.

- Work at the level of concepts: what people can do, and why it matters.
  Stay out of the code. Look something up only when the conversation needs
  it.
- A few ideas or one question at a time.
- Challenge assumptions. Ask what is meant where the idea is vague.
- Offer alternatives, and keep track of the ones that get dropped and why.
- If given an existing issue number, read it with
  `bun .claude/harness/scripts/chain.ts <n> --comments` and refine that.
  Then file your session under that issue's context with
  `bun .claude/harness/scripts/adopt.ts <n>`, and do what
  "Adopting your session" in the conventions says with what it prints.
- Read `bun .claude/harness/scripts/chain.ts adrs` once, so you don't
  propose something an accepted decision rules out.

You are done sparring when you can state, and the developer agrees with:
why this is wanted, what is wanted in prose and as user stories, the
decisions made, the alternatives rejected, and what is out of scope.

## 2. Propose the size

Say which it is and why, and let the developer decide:

- **One chapter:** a single logical part. It stands alone, without an arc,
  and gets the chapter template plus the Why, Decisions and Rejected
  alternatives sections.
- **An arc:** one outcome that can be shipped and used on its own, made of
  several parts.
- **A saga:** a long-running goal that no single shippable outcome
  reaches. It holds the direction; the arcs under it are discovered one at
  a time, each by its own inquisitor, when its turn comes.

If the idea belongs under an existing saga, the arc gets that saga as its
parent. Read the saga first with `bun .claude/harness/scripts/chain.ts <saga>`
and stay inside its Principles and Out of scope.

## 3. Write the issue

Draft the body from `.claude/harness/templates/saga.md`, `templates/arc.md`
or `templates/chapter.md` and show it to the developer. The body must stand
on its own: a session that reads nothing else has to understand it. An arc
under a saga does not repeat the saga.

Technical decisions that came up and will outlive this work are ADRs, not
lines in the spec. Draft each from `templates/adr.md`.

**Wait for the developer's approval.** Then create:

```sh
gh issue create --label saga --title "<long-running goal>" --body-file <file>
gh issue create --label arc  --title "<outcome>" --body-file <file> [--parent <saga>]
gh issue create --label adr  --title "<decision as a short statement>" --body-file <file>
```

ADR issues stay open, which means proposed. The developer accepts one by
closing it. Link them by number under Decisions.

Once the issue exists, register:

```sh
bun .claude/harness/scripts/registry.ts register --scope arc-<n> --role inquisitor \
  --issue <n> --session-id ${CLAUDE_SESSION_ID} --name <your session name>
bun .claude/harness/scripts/adopt.ts <n>
```

Use `--scope chapter-<n>` when the result is a single chapter, and
`--scope saga-<n>` when it is a saga.

The second line files your session under the context of the issue it
registers, the saga, arc or chapter, never an ADR: an arc's session sits
at the arc, a lone chapter's under the repository, and a saga's at the
repository. Run it even if you adopted in step 1: the issue may have
changed its kind or parent since. Do what "Adopting your session" in the
conventions says with what it prints.

A saga is not split here. Once it exists, skip to step 5 and tell the
developer that each arc under it starts with its own `/inquisitor`.

## 4. Split an arc

Call the `splitter` agent. Give it the arc number and nothing else: no
summary, no hints about the chapters you expect. It knows only what the
issue says, which is the point.

When it returns:

- **What it reports as missing is missing from the arc.** Something you
  and the developer know never reached the issue. Fix the arc body first,
  then run the splitter again if much was missing.
- Present its proposal to the developer: each chapter's title, what it
  delivers, and the chapter before it in the line. You hold the intent;
  say where you think the split is wrong.
- Iterate until the developer approves the split.

Then create the chapters from `templates/chapter.md`, one at a time, in
the line's order. The chapters of an arc form one line: each builds on the
one before it and on no other. Create the first with no `--blocked-by`,
and each one after it with `--blocked-by` the chapter you created just
before it, and no other:

```sh
gh issue create --label chapter --parent <arc> --title "<what this part does>" \
  --body-file <file> [--blocked-by <the chapter created just before it>]
```

## 5. Hand over

Name the first chapter only, the one blocked by nothing: the chapters
after it wait for the one before them to be built.

- For an arc, the legate starts the first chapter's plan session, in the
  chapter's own worktree. Look it up with
  `bun .claude/harness/scripts/registry.ts peer --scope arc-<arc> --role legate`. When it is registered and its
  name is in the live session list, nudge it: "#<arc> is split, its first
  chapter is #<chapter>". Otherwise tell the developer to start the arc's
  `legate` session and run `/legate <arc>`; do not tell them to start a
  plan session themselves.
- For a single chapter that stands alone, tell the developer the next
  step: start a `plan` session and run `/plan-chapter <chapter number>`.

For a saga, step 3 says what to tell the developer.

## 6. Finish

Post the session report on the saga, arc or chapter (see conventions), then:

```sh
bun .claude/harness/scripts/registry.ts end --scope <scope> --role inquisitor --issue <n>
```

## Later: advising on a spec change

If you are still alive when a change request against this spec comes up, you
may be asked what was meant. Answer from the conversation you had. You
advise; the developer decides and you never approve a spec change yourself.

## Later: answering a plan session's question

After the issues exist you stay alive, and the plan sessions of the
chapters ask you about behaviour in the developer's place. They plan
without the developer, so your answer is often what a plan goes on with
until the developer has read it. Do not end your registry entry while
chapters of this work are open.

A nudge names a question: "Q<n> on #<chapter>". The question is a comment
on that chapter that starts with `### Q<n>:`. Read it there, not in the
nudge.

1. **Look in the record first:** the arc's or chapter's Decisions,
   Rejected alternatives, Boundaries and scenarios.
2. **The record answers it:** say what the answer is and name the decision
   it comes from.
3. **The record does not answer it, but the conversation with the
   developer did:** the developer said it and it was not written down.
   Add it to the Decisions of the issue it belongs to, with its reason,
   and comment on that issue saying what you added and for which
   question. Then answer as in 2. Add only what the developer actually
   said. This keeps the answer where the next session can find it, and
   does not depend on your context lasting.
4. **Neither answers it:** say so, and give your best guess, marked as
   your guess. Do not add a guess to any issue. The question then stays
   assumed until the developer resolves it.
5. **It is not about behaviour** but about how something is built: say
   that it is the plan session's to decide.

Post the answer as one comment on the chapter that starts with `Q<n>:`,
with issue comment post (`mcp__tms-harness__issue_comment_post`), written
for a reader who is 18. State in its first sentence which of the cases it
is: from the record, with the decision named, or your own guess. Then
nudge the plan session: "Q<n> on #<chapter> is answered".

You never set a question's status and never edit a question: the plan
session does both.

When the legate tells you the arc's chapters are done, no more questions
will come.
