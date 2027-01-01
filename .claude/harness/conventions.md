# Harness conventions

Every stage skill reads this first. It holds the rules the stages share.

Paths below are relative to the project root. Scripts run with `bun`.

## The record

- **GitHub is the record.** Everything a later session needs is in an issue
  body, an issue relation, a comment or a PR. If it is only in your context,
  it does not exist.
- **Messages between sessions are nudges.** A message says "look at #N" and
  nothing more. It never carries content. A lost message must cost a delay,
  never information. A nudge about a decision goes out only once GitHub
  shows the decision, for example the change request closed or the comment
  posted.
- **The developer's word is on GitHub before a session acts on it.** A
  session that passes on something the developer said, for another
  session to act on, first posts a comment on the issue the word is
  about: the first line is `The developer said:`, then the developer's
  words as a quote, unchanged, and nothing else. Only then does it nudge,
  naming the issue. Every session treats such a comment as the
  developer's word, as it treats a comment the developer wrote. A session
  told the developer's word without such a comment does not act on it
  yet: it asks the session that sent it to post the comment, and acts
  once the comment is there. A `Sent back:` reply on a review thread is
  the developer's word on GitHub in its own form: the chapter master writes
  it as its skill's step 8 "The developer's word on a thread" shows, with no
  `The developer said:` comment, and the implementing session acts on
  it.
- **State is looked up, not remembered.** Whether a peer is busy comes from
  the live session list. Whether a scene's PR exists comes from the stack.
  Whether a worktree is free comes from `git status`. The one exception:
  whether a reviewer call answered, which leaves nothing on GitHub when it
  opens no thread. The chapter master knows it from its own calls, and its
  skill says how the ready report uses it.

## Language

`GLOSSARY.md` at the project root holds the project's terms. Read it, and
use its terms exactly, in issues, comments, PRs and code. When a term is
settled or changes during your work, update the file in the same change.

## Issues

Work is described at four levels, top down. The words in brackets are the
nearest agile terms, given here once and used nowhere else:

| Label | Is | Body template |
|---|---|---|
| `saga` (≈ initiative) | a long-running goal that spans several arcs | `.claude/harness/templates/saga.md` |
| `arc` (≈ epic) | one outcome that can be shipped and used on its own: what we want and why | `templates/arc.md` |
| `chapter` (≈ feature) | one logical part of an arc; holds end-to-end scenarios | `templates/chapter.md` |
| `scene` (≈ task) | one PR; the body is the implementation plan | `templates/scene.md` |

A **scene** is an issue. A **scenario** is a Gherkin block inside a chapter
or scene body. Never shorten "scenario" to "scene", and never call a scene a
scenario.

Two more labels sit beside the levels:

| Label | Is | Body template |
|---|---|---|
| `adr` | a technical decision that outlives a chapter | `templates/adr.md` |
| `change-request` | a proposed edit to a plan, spec or ADR | `templates/change-request.md` |

- Parents:
  - a scene always has a chapter parent;
  - a chapter has an arc parent, or stands alone;
  - an arc may have a saga parent;
  - a saga has no parent.
- Relations are GitHub's own, never body text:
  `gh issue create --label scene --parent <chapter> --blocked-by <scene>`,
  `gh issue edit <n> --add-blocked-by <m>`.
- Titles have no numbering.
- Nothing is repeated down the chain. Read upwards instead.
- Checkboxes (`- [ ]`) are only for steps a human must do.
- Issues created before this harness (label `enhancement`, numbered titles)
  are left as they are.
- If a label is missing, run `bun .claude/harness/scripts/labels.ts`.

### Read the chain

```sh
bun .claude/harness/scripts/chain.ts <issue>             # saga, arc, chapter, scene, top down
bun .claude/harness/scripts/chain.ts <issue> --comments  # plus the issue's comments
bun .claude/harness/scripts/chain.ts <issue> --brief     # saga and arc as their heading line only
bun .claude/harness/scripts/chain.ts adrs                # index of decisions
bun .claude/harness/scripts/chain.ts requests <issue>    # change requests against it
```

Each heading line names every label of the issue, its kind first:
`# #<n> [scene, ready-for-development; open] Title`. For a scene, the
chain also prints the chapter's questions that the scene's Approach names
("Rests on Q2"), from the strategos's comments on the chapter, and
names a question it cannot find. Read this file in a call of its own, not
together with the chain: the two together are more than one result holds.

### ADRs

An ADR is an issue with the `adr` label, written from the template. Its
number is the issue number. Open means proposed; the developer accepts it by
closing it. An accepted ADR is never edited: a new ADR supersedes it and
links to it. Only decisions that someone working on a different chapter
later needs to know become ADRs. A decision that matters only inside one
chapter goes in the Approach of the scenes it affects.

## Changing a plan, spec or ADR

Only the author side edits these. The session that wants the change never
does.

1. Make a real attempt first.
2. Open a change request from the template, with
   `--label change-request --blocking <the waiting scene>`.
3. Stop work on that scene and nudge the decider:
   - scene body (the plan): the strategos of the chapter decides;
   - chapter, arc, saga or ADR (the spec): the developer decides. Ask the
     developer directly; the inquisitor or the strategos may advise.
4. The decider checks **New information** first. No new fact means the
   request is rejected. A hard problem is not a reason to change a spec.
5. Accepted: the decider edits the body, comments what changed and why,
   and closes the request. Rejected: closed as not planned, with the reason.

Touching a file outside a scene's "Files likely touched" is **not** a change
request. It is a deviation: go ahead, and explain it in the PR description
and the session report. Deviations are expected. Only unexplained ones are a
problem.

## Sessions

The developer starts the inquisitor and, for an arc, its legate. The legate
starts each chapter's strategos and chapter master, and the chapter master
starts the implementing sessions. For a chapter that stands alone, the
developer starts the strategos and the chapter master. In a chapter run
without a chapter master, the developer starts them, calls the reviewer and,
when the last scene is done, calls the evaluator for the chapter. A stage
skill's argument is the issue number and nothing else; notes for a run go in
a comment on the issue. There is one session per role and issue. Every kind
of session and agent is in this table:

| Name | Is | What it does | Works on, lives until | Started with |
|---|---|---|---|---|
| inquisitor | session | spars with the developer about something new and turns it into issues, then answers each strategos's questions about behaviour | a saga, an arc, or a chapter that stands alone; until the chapters of its work are closed | `/inquisitor`, older `/discover` |
| legate | session | starts each chapter's strategos and chapter master in order | one arc; until the developer says it is no longer needed, after the arc's chapters are closed | `/legate` |
| strategos | session | plans one chapter and decides changes to that plan | one chapter; until the retro has its answer, after the chapter's stack merges | `/strategos`, older `/plan-chapter` |
| chapter master | session | runs the building of one chapter, scene by scene, lands the chapter and starts the retro | one chapter; until the retro has its answer, after the chapter's stack merges | `/chapter-master`, older `/coord` |
| impl | session | builds one scene, from its plan to its merged PR, and owns its review fixes | one scene; until the retro has its answer, after the chapter's stack merges | `/impl`, by the chapter master, or by the developer in a chapter run without one |
| retro | session | gathers what hindered a chapter's sessions and proposes edits to the harness | one landed chapter; until its findings are handled | `/retro`, by the chapter master, or by the developer in a chapter run without one |
| scout | agent | maps the code and the earlier issues that one chapter touches, as a comment on the chapter | | called by the strategos |
| archivist | agent | answers one specific question from the record on GitHub | | called by the strategos |
| splitter | agent | proposes how to split one arc into chapters, knowing only what the arc's issue says | | called by the inquisitor |
| reviewer | agent | reviews one PR, leaves each finding as a review thread on it, and judges the replies when called again | | called by the chapter master, or by the developer in a chapter run without one |
| evaluator | agent | judges whether a diff satisfies the intention of a scene, or of a whole chapter's stack, scenario by scenario | | called by the impl session for its scene, and for the chapter by the chapter master, or by the developer in a chapter run without one |
| transcript-investigator | agent | answers one question about one session's transcript | | called by the retro |

A name says what a session does and carries no rank: a strategos is a
general in the world outside, and here it is started by a legate and plans
one chapter. The older commands are a second way in and do exactly what the
new ones do; the registry and everything the harness writes use the new
name, which the registry holds as the command without its slash, such as
`chapter-master`.

### Registry

The registry is an address book: who to message. It never says whether a
session is busy or done.

```sh
R=.claude/harness/scripts/registry.ts
bun $R register --scope chapter-<n> --role <role> --issue <issue> \
                --session-id <your session id> --name <your session name>
bun $R peer --scope chapter-<n> --role <role> [--issue <issue>]
bun $R list --scope chapter-<n>          # live entries; --all includes ended
bun $R end  --scope chapter-<n> --role <role> --issue <issue>
```

- Register as the first step of a stage skill; mark the entry ended as the
  last. Never delete entries: `/retro` needs them and clears them itself.
- A session that starts another starts it with
  `bun .claude/harness/scripts/start.ts <skill> <issue> --model <name>`,
  which writes the new session's entry, with the folder it works in,
  before it starts it in tmux. An implementing session registers itself
  only in a chapter run without a chapter master; a strategos or a chapter
  master registers itself as well, which rewrites the same entry.
- Your session name is the one the live session list reports for this
  session. Your session id is given in the skill text.
- `--scope` is `chapter-<n>`. An inquisitor uses the issue it
  produces: `saga-<n>`, `arc-<n>` or `chapter-<n>`.
- `peer` without `--issue` answers with the one entry of the role in the
  scope that is not ended. With none it says `no such session is
  registered`; with several it names each one's issue and session name and
  asks for `--issue`.
- Before trusting an entry, check that its name is in the live session
  list. Ignore entries that are not.

### Adopting your session

A stage skill files its own session under the context of the issue it
works on, so the developer sees the chapter's sessions together in tms's
contexts view:

```sh
bun .claude/harness/scripts/adopt.ts <issue>
```

- The path is `<repository> / #<arc> / #<chapter>`: the repository's short
  name, then the number of each arc and chapter in the chain. A saga and a
  scene are not levels, so a scene's session sits at its chapter. A session
  that works on a whole arc sits at the arc, and one that works on a saga
  sits at the repository.
- The context keys are issue numbers and not issue titles, because a
  context is found by its exact context key: a retitled issue would
  otherwise open a second context.
- It adopts the session it runs in, through the `tms` on `PATH`, into the
  developer's real store. That is on purpose, and the one exception to the
  rule on running the product's CLI under "Never".
- It exits 0 whatever happens, and is silent outside tmux, with no `tms`
  on `PATH`, with a `tms` too old to adopt, or when `gh` fails. Carry on
  either way.
- After a successful adopt, it prints one entry for each level that is an
  arc or a chapter and has no title yet: the issue's number and title, the
  headings beside it with their titles, and the command to run. Give each
  one a title of at most 30 characters, in the style of the titles beside
  it:

  ```sh
  bun .claude/harness/scripts/adopt.ts title <issue> "<text>"
  ```

  A text that is empty or too long is refused with exit 1: shorten it and
  run it again. A level that already has a title keeps it; the first
  session to arrive gives a heading its title. When the adopt prints
  nothing, go on.
- Say nothing about contexts or titles to the developer.

### Reaching a peer

1. Look the peer up in the registry.
2. Check it against the live list of local Claude sessions: the `ListAgents`
   tool. Its first line names your own session ("This session is
   <name>"); that is your session name.
3. Send it a one-line nudge naming the issue or PR to look at: `SendMessage`
   to the peer's name as `ListAgents` prints it. When two live rows share
   that name, add the row's ` [ref]` to the name, as `ListAgents` says.
4. If it is not registered or not live, tell the developer which session to
   start (role, issue, and the skill to run). Do not do the peer's job.

### Is the worktree free?

A chapter has one worktree, shared by its `impl` sessions in turn. It is
free when both hold:

- no `impl` session registered for the chapter is working, according to the
  live session list, and
- `git status --porcelain` in the worktree prints nothing.

An idle session with uncommitted changes has stopped halfway. The worktree
is not free.

The chapter's strategos may sit in the worktree too, from the start of
planning, but it changes no file there once the chapter master has started,
so only the `impl` sessions count.

## The stack

One scene is one PR. A chapter's PRs form one stack, managed with `gh stack`
(an extension, still early: check `gh stack <command> --help` if a command
behaves differently than described here).

The steps on the stack, and on a PR's review threads, are tools of the
`tms-harness` mod, `mcp__tms-harness__<name>`. They have no command line.
A session that is not offered a tool it needs says so and stops; the
developer restarts it, or names the tool in its agent's frontmatter.

A scene's branch is named `<type>/<scene number>-<short-name>`, where the
type is the conventional-commit type of the scene's main change (feat,
fix, docs, style, refactor, perf, test, build, ci, chore or revert), and
the short name is lowercase words joined by `-`. Create
it with one call of stack branch create (`mcp__tms-harness__stack_branch_create`),
from a branch of the stack: it reads the stack from the branch it is
called on, as stack status does. It creates the branch from the scene
issue and adds it to the stack: on the top branch, or, for the scene that
starts the stack, on the `base` you give it, which only that scene gives.
It refuses, changing nothing, a name that breaks the rule above, a branch
that exists, and a stack that needs a restack or whose top branch is not
pushed. Its answer is stack status, with "<branch> is in the stack".

Push the stack with stack push (`mcp__tms-harness__stack_push`), never
with `gh stack push` alone. It runs `gh stack push`, then stack status, and
answers with status's branches. It fails, naming them, when any branch is
still not pushed, whatever `gh stack push` reported: that push is not
atomic, so some branches may have moved and others not. It refuses
`no stack yet`, and a branch that origin is ahead of, and then pushes
nothing: a push would discard the commits on origin. It does not restack:
a branch that needs one is pushed as it is. After `gh stack sync` or
`gh stack submit --auto`, which push too, check with stack status.

```sh
gh stack view --json                   # the stack and its PRs
gh stack sync                          # fetch, restack onto a moved base, link PRs; meant to push, but has not always
gh stack rebase --downstack            # only the owner of a conflicting branch, from that branch: restack up to it
gh stack submit --auto                 # push and open missing PRs, as drafts
```

What may rewrite a branch below the top of the stack:

- **Never a fix.** A problem in an earlier scene is fixed forward, in the
  chapter's fixes scene. A fix is committed only to the top branch, with
  no restack.
- **A base branch that has moved.** A stack needs a restack when a branch
  does not contain the branch it sits on. Call stack status
  (`mcp__tms-harness__stack_status`) from a branch of the stack. It fetches the base and lists every branch, bottom up,
  with its `parent` (`origin/<base>` for the bottom branch, the branch
  below it for every other) and `needsRestack`, true when the branch does
  not contain its parent. On a detached HEAD or a branch in no stack it
  answers `no stack yet`.

  The base has moved when the bottom branch needs one. A branch higher up
  needs one after a conflict below it was resolved, until the sync is run
  again.

  The stack is restacked once per move, between scenes: by the session
  starting the next scene, or, when every scene is done, by the session of
  the top scene when the chapter master asks before the chapter evaluation.
  Never while a session is mid-scene or an evaluator is running. The session
  commits first, runs `gh stack sync`, pushes with stack push, which checks
  that every branch is pushed (as below), and runs the tests at the top. It
  builds nothing until all of that holds and no branch needs a restack.
- **A base that merged.** When the branch the stack sits on merges into
  another branch, its commits arrive there under new ids, and
  `gh stack sync` cannot move the stack. This happens to a chapter's
  stack that sits on the stack of the chapter below when that stack
  merges. The arc's legate, told by the chapter master of the lower chapter
  that it has landed, nudges the chapter master above, or without a legate
  the developer tells it; the chapter master then nudges its top scene's session
  (the chapter master's "The base has merged"). That session calls stack move
  (`mcp__tms-harness__stack_move` with the new base) from a branch of the
  stack, with the worktree clean and every branch pushed. It needs no
  leave from the developer: it refuses, changing nothing, when the old
  base has no merged PR into the new one or is no longer on origin (its
  answer names the push that puts it back), and puts
  every branch back, pushing nothing, when a rebase conflicts or would
  change a branch's changes against the branch below. Otherwise it rebases
  every branch bottom up, pushes them all with a lease, moves the stack on
  GitHub, and answers with stack status and every PR's base. If a step on
  GitHub fails, its answer says what is done and which commands are left;
  calling it again goes on from there. Then run the tests at the top.
- **A conflict in a lower branch stops the restack there.** `gh stack sync`
  names the branch and puts every branch back as it was. The session
  nudges the chapter master, naming that branch, and waits. Nobody resolves
  a conflict in another scene's code: the chapter master gives the worktree
  to the session that owns the branch, which checks it out, runs
  `gh stack rebase --downstack`, resolves the conflict in its own code, and
  runs `gh stack rebase --continue`. A downstack rebase rewrites every
  branch below the owner's as well as its own, which is why the owner pushes
  them with stack push before anyone else syncs. The owner carries the
  restack on: it runs `gh stack sync` again itself, from its branch, which
  goes on with the branches above it. If that sync stops on another branch,
  the owner pushes what it has with stack push and nudges the chapter
  master, naming that branch, and the chapter master gives the turn to that
  branch's owner, who does the same. If it finishes, the owner pushes with
  stack push, checks out the top branch, runs the tests there and nudges the
  chapter master that the stack is restacked. A conflict in the restacking
  session's own branch it resolves the same way itself.
- The session that restacked says so in its session report, naming the
  branches that moved.

- Never run `gh stack submit` without `--auto`, and never run
  `gh stack modify`: both open an interactive screen.
- No session merges, unless the chapter master asked it to, on the
  developer's request, as the implementing skill's step "A merge you are
  asked for" shows: then the implementing session of the top scene runs
  `gh stack merge` for the whole stack, or, after that is refused, each
  implementing session runs `gh pr merge` for its own PR. Without that
  nudge, no session runs `gh stack merge`, `gh pr merge` or anything
  else that merges. The chapter master and the legate never merge.
- `gh stack` does not stash. Commit before any restack.
- A branch is pushed when stack push or stack status says `"pushed": true`
  for it: its `local` head and its `remote` head, read from origin, are the
  same commit. `remote` is null for a branch that is not on origin.

  A push is verified when stack push answers without a refusal. If a
  branch is not pushed, push with stack push.
  A sync that reports success may have pushed nothing.
- PRs open as drafts when their scene passes evaluation, and are marked
  ready together after the stack-level evaluation. A ready PR never goes
  back to draft, not for a restack and not for a review thread: ready
  means its first implementation is done. Whether a stack may be merged
  is told by the ready report and the open threads, never by the draft
  state.
- A PR description names its scene as `Scene: #N`. The branch is created
  from the scene issue so that the PR shows under its scene. That also
  links the PR to the scene, so GitHub closes a scene whose PR merges into
  the default branch. The chapter master closes what is left after the
  merge, or `/land` in a chapter run without a chapter master.

## Comments

The developer and the sessions post on GitHub with one account, so the
login does not tell them apart. A mark does: every comment a session posts
ends with the hidden line `<!-- tms-harness -->`.

- Every comment a session posts on an issue goes through issue comment
  post (`mcp__tms-harness__issue_comment_post`), with the issue's number
  and the body. One on a PR goes through PR comment post
  (`mcp__tms-harness__pr_comment_post`), with the PR's number and the
  body, or through the thread tools on a review thread. Each adds the
  mark itself. Issue comment list (`mcp__tms-harness__issue_comment_list`)
  and PR comment list (`mcp__tms-harness__pr_comment_list`) list the
  comments of an issue or a PR with whether each is ours, and
  `thread_list` says it for each reply. GitHub numbers issues and PRs
  alike; each comment tool refuses a number of the other kind and names
  the tool for it.
- A **developer's thread** is a review thread whose first reply is not a
  session's: `thread_list` reports `ours: false` on that reply. The
  developer opened it. No reviewer judges it, and no session resolves it:
  it stays unresolved until the developer resolves it.
- A session edits a comment of its own, on an issue or a PR, with comment
  edit (`mcp__tms-harness__comment_edit`), with the comment's id from a
  list tool and the whole new body. It keeps the mark, and refuses a
  comment without it: a session never edits the developer's words.
- `gh issue comment`, `gh pr comment` and `gh issue close --comment` are
  not used: they post without the mark. To close an issue with a comment,
  post it with the tool, then run `gh issue close` without `--comment`.
- A PR or issue body is not a comment, and is still written with `gh`.
- Among the sessions only the reviewer opens review threads. A note for
  the developer that answers no finding, such as "this was built on a
  proposed ADR", is a comment on the PR that starts with
  `For the developer:`, posted with PR comment post. The reviewer reads
  only threads, so it never takes the note for a finding. A ruling's
  `For the developer:` reply on a thread stays a reply on that thread.
- A session that waits on a PR, and on nothing else, watches it with pr
  watch (`mcp__tms-harness__pr_watch`) and ends its turn, instead of
  waiting on a timer. The watch starts a turn only for what no harness
  session made: a comment, review or review comment without the mark,
  or a commit without the harness's `Co-Authored-By: Claude` trailer.
  It also starts one when the PR merges or closes, and then ends. Pr
  unwatch (`mcp__tms-harness__pr_unwatch`) ends a watch sooner.

## Session report

The last step of every stage skill. Fill
`.claude/harness/templates/session-report.md` and post it as a comment on
the issue the session worked on, with issue comment post
(`mcp__tms-harness__issue_comment_post`): the issue's number, and the filled
template as the body.

Every session posts its report, always. Keep the three headings exactly,
and leave out a heading with nothing under it: with nothing under any
heading, the report is the title line alone. A missing report then always
means one was not written. Report what happened plainly. `/retro` compares
the report with the transcript, and trouble the report left out counts
against the harness, not for the session.

## Never

- Never close an issue that has open sub-issues.
- Never edit a plan, spec or ADR you did not author.
- Never post transcript content, local paths or session names to GitHub.
- Never run the product's CLI by hand unless its state path and its tmux
  server are set on that same command (`TMS_STATE_PATH` and `TMUX` in tms),
  or the run goes through the test helper. A hook of the `tms-harness` mod
  refuses a Bash command that runs tms directly without both set on that
  same command; an export earlier does not count. The one exception is
  `adopt.ts` (see "Adopting your session"), which is meant to reach the
  developer's real store.
- Never use real people, customers or project names in examples and test
  data.
