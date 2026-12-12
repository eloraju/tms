# tms

A tmux popover that shows which agent session needs you and what it is part of.

## Language

**Session**:
A tmux session. It is what the picker lists, and it can hold several **Agent sessions** at once.
_Avoid_: workspace, window

**Session id**:
The id tms gives a **Session**, a UUID kept in the session option `@tms_id`. It survives renames, and everything the **Store** says about a **Session** refers to it (#74). Not tmux's own `$N` session id, which is reused after a server restart. In code it is `tmsId`, after the option.
_Avoid_: stable id

**Agent session**:
One conversation with an AI coding tool such as Claude Code, running in a pane of a **Session** and identified by the tool's own id.
_Avoid_: Claude session, conversation, chat

**Context**:
A heading that **Sessions** are grouped under. It is addressed by its **Context key** and may have a **Title**. A **Context** can sit inside another, to any depth, like a heading with subheadings. It is tms's own concept and does not depend on any issue tracker or way of working.
_Avoid_: work item, group, project, feature

**Context key**:
The short handle a **Context** is addressed by, chosen by a person. It is typed in commands, it forms paths such as `Atreides / Arrakis`, and a **Context** is found by it exactly. Always written in full: "key" alone means a keyboard key.
_Avoid_: name (for a **Context**), key (on its own), context id, handle

**Title**:
The one line that says what a **Context** is about. A **Context** may have none.
_Avoid_: description (for a **Context**)

**Member**:
A **Session** that currently belongs to a **Context**.

**Adopt**:
To make a **Session** a **Member** of a **Context**, at any time and from outside that **Session**.
_Avoid_: link, attach, assign

**Release**:
To take a **Session** out of its **Context**, so that it is a **Member** of none.
_Avoid_: unlink, detach, remove

**Contexts view**:
The picker's view that shows **Sessions** under the **Contexts** they are **Members** of, each **Context** a heading indented under the one it sits in, with the **Sessions** in no **Context** after the headings. **Archived** **Contexts** are not shown. In config it is `contexts`.
_Avoid_: context tree, work view

**Scope**:
What the **Contexts view** shows: one **Context**, as its own **Sessions** and the **Contexts** inside it with no heading for itself, or everything. Narrow, widen and reset move it. It is held as the path of **Context keys** from the top-level **Context** down, and a path that leads nowhere falls back to its longest leading part that is shown. A change of a **Context key** rewrites a path that is the renamed **Context**'s or starts with it, so the **Scope** follows a rename; it does not follow a move. It is one of **What the picker remembers**: the picker opens in the **Scope** it was left in, and a fallback is not remembered. The **Sessions view** has none.
_Avoid_: focus, selector, filter

**Sessions view**:
The picker's flat view of all **Sessions**, with no headings. In config it is `sessions`.
_Avoid_: list view, list, flat list

**Destination step**:
The picker's step, opened by a move, that lists the **Contexts** that are not **Archived** and one more row, and takes the choice of where what is moved goes. The row is "no context" when sessions are moved and "top level" when a **Context** is; a moved **Context** and the **Contexts** inside it are not listed.
_Avoid_: target picker, move dialog, destination view

**Selection**:
The **Sessions** chosen with `space` in the **Contexts view** for one move or one create, in the order they were chosen. It is kept only while the picker is open, and is not one of **What the picker remembers**. A **Context** is never in it.
_Avoid_: multi-select, marked sessions, picked sessions

**Context history**:
The record of the **Agent sessions** behind a **Context**: those that ran in its **Members**, and those its **Members** brought with them when they were adopted. It is kept after those **Sessions** end, and only grows until its **Context** is cleared.
_Avoid_: history (on its own)

**Archived**:
A **Context** with no **Members**, in itself or in any **Context** inside it. It is hidden from the picker but remembered, and becomes active again when a **Session** joins it.
_Avoid_: dormant, closed, parked

**Clear**:
To remove an **Archived** **Context** from the **Store**, with the **Contexts** inside it and their **Context history**. It happens only on request, never on its own. Replacing an **Archived** **Context** that has the **Context key** another **Context** is given is such a request, asked for with `--replace-archived` on the command line, and in the picker by confirming under the line that says it replaces an archived **Context**.
_Avoid_: delete, purge, prune, forget

**Unused**:
How long a **Context** has gone with nothing recorded in it: no adoption, release, change of **Title**, change of **Context key**, move, or **Agent session** starting or ending in a **Member**. It counts from the **Context**'s own last record, not from the **Contexts** inside it, because no part of tms runs when a **Session** ends.
_Avoid_: idle, stale, inactive

**Store**:
The one local SQLite file where tms keeps what must outlive a tmux **Session**: **Contexts**, their **Members**, **Context history**, and what the picker remembers. tmux stays the truth for what exists now; the **Store** holds intent and history, never agent state (#73).
_Avoid_: database, db, state file

**What the picker remembers**:
The values the picker opens with as it was left, kept in the **Store** until they are changed, one of each for the picker as a whole: whether the preview is shown, and the **Scope** of the **Contexts view**, as its path of **Context keys**. Each is written when it changes (#43).
_Avoid_: settings, preferences, picker state

**Scene**:
A GitHub issue with the `scene` label: one pull request's worth of work. It is the lowest of the four levels the harness conventions describe (saga, arc, chapter, scene).
_Avoid_: task, step, ticket, to-do

## Relationships

- A **Session** holds any number of **Agent sessions**
- A **Context** has at most one parent **Context**
- A **Context** has one **Context key**, unique among the **Contexts** with the same parent, and at most one **Title**
- A **Context** has any number of **Members**; a **Context** with none is **Archived**
- A **Context** keeps one **Context history**

## Flagged ambiguities

- "session" meant both a tmux session and a conversation with Claude. Resolved: **Session** is the tmux one; the other is an **Agent session**.
- "context" also means an agent session's context window. Resolved: that one is always written "context window".
- "work item" (from #10 and the old slice 3 steps) is replaced by **Context**.
- "name" and "description" were a **Context**'s two values. Resolved: they are its **Context key** and its **Title**. A **Session** still has a name.
- "select" is the config's older word for what `enter` does: the action `select` switches to a **Session**, folds a heading, or moves to the row of the **Destination step**. Resolved: the action keeps its name, and to select a **Session** is to put it in the **Selection**, which the action `toggleSelection` does.
- "selected" was also said of the row under the cursor. Resolved: that row is "highlighted"; "selected" is only for a **Session** in the **Selection**.
- "task" was a level of the work tree in #10, and later the name of the GitHub issue for one pull request. Resolved: that issue is a **Scene**, and "task" is no longer a term.
