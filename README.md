# tms

tmux session picker: sessions under the contexts they belong to, and a flat view of all sessions
that can be filtered, both marked with the state of the coding agents in each session.
TypeScript + OpenTUI (React) on Bun, compiled to a single binary.

```sh
bun install
bun test
bun run link           # build, then symlink dist/tms as ~/.local/bin/tms (TMS_BIN_DIR to change)
tmux display-popup -E -w 80% -h 70% tms
```

See `PLAN.md` for the original behaviour spec.

## Key bindings

`?` shows the bindings in effect, grouped, and `?` or `esc` closes them again. The defaults:

| keys | action |
| --- | --- |
| `j`/`k`, arrows, `^n`/`^p` | move; `gg`/`home` and `G`/`end` jump to the ends |
| `enter` | switch to the session, or fold a heading; in the destination step, move the sessions or the context to the row under the cursor |
| `/` | search either view, or filter the rows of the destination step; in the sessions view, `enter` with no match creates a session named after the query |
| `^t` | flip between the contexts view and the sessions view |
| `s` | the next sort order, in the sessions view only |
| `h`/`l` (`left`/`right`, `tab`) | fold and unfold headings |
| `L` | narrow the contexts view to the context under the cursor |
| `H` | widen the contexts view by one level |
| `0` | show all contexts |
| `p` | show or hide the preview of the session under the cursor |
| `J`/`K` | scroll the preview while it is shown |
| `n` | new session, named in a prompt (see [New sessions](#new-sessions)) |
| `r` | rename the session; on a heading of the contexts view, edit its context (see [Editing a context from its heading](#editing-a-context-from-its-heading)) |
| `x` | kill the session (`y` confirms a kill) |
| `space` | in the contexts view, select the session under the cursor, or take it out of the selection |
| `m` | in the contexts view, open the destination step for the selected sessions, or with none selected for the session or the context under the cursor |
| `c` | in the contexts view, create a context for the selected sessions, or with none selected for the session under the cursor (see [Creating a context](#creating-a-context)) |
| `esc` | clear the selection first, then the search, or quit; in the destination step, clear its filter or leave the step; `q` and `^c` quit |

The picker opens with the preview hidden and its rows across the full width. `p`
(`keys.togglePreview`) shows the preview beside the rows, in either view, and hides it again;
changing view leaves it as it is. While it is hidden, nothing is read from the sessions' panes
for it. The picker remembers whether the preview was shown, in its store, and opens the same way
next time, after tmux or the machine restarts too.

Every action can be rebound under `keys` in the config (see below).

## Configuration

tms reads the first of:

1. `$TMS_CONFIG_PATH`
2. the path given with `-C <path>` (`--configuration-path`), as in `tms -C ~/dev/sessions-only.json`
3. `$XDG_CONFIG_HOME/tms/config.json` (`~/.config/tms/config.json`)

`-C` goes before any command (`tms -C <path> config check`), so several configs can sit side by
side and be tried out without touching the default one. Agent hooks run `tms agent status` on
their own, so a config whose resolvers they need is better set with `$TMS_CONFIG_PATH`.

Every key is optional, and a missing default file means defaults. A path given with
`$TMS_CONFIG_PATH` or `-C` has to exist. The schema in
[`schema/config.schema.json`](schema/config.schema.json) lists every setting with its default, and
editors use it for completion when the file starts with:

```json
{ "$schema": "https://raw.githubusercontent.com/eloraju/tms/main/schema/config.schema.json" }
```

A file that isn't valid gets a warning in the picker's footer, and tms runs on defaults.

```sh
tms config check   # validate; exits 1 if the file can't be used
tms config show    # the config in effect, defaults filled in
tms config path
```

After changing the schema, `bun run generate` rebuilds the validator (`bun run build` does it too).

The picker's colours are under `theme`, each a `#rrggbb` colour; [agent state](#agent-state)
colours are under `agent.states`:

| Key | Default | Colours |
|---|---|---|
| `accent` | `#7aa2f7` | titles, the cursor marker, fold marks |
| `dim` | `#737aa2` | secondary text: timestamps, help, a heading's context key and count |
| `border` | `#3b4261` | borders |
| `selectedBg` | `#283457` | the background of the highlighted row |
| `match` | `#ff9e64` | characters matched by the search |
| `heading` | `#9aa5ce` | the text of a context heading that no agent state colours |
| `current` | `#9ece6a` | the current session's name in the contexts view |
| `error` | `#f7768e` | error and kill-confirm messages |

### Views

The picker has two views: the [contexts view](#contexts-view), `contexts`, and the sessions view,
`sessions`, a flat view of all sessions. `views` is an ordered list of one or both names, and the first
is the view tms opens in. The default is `contexts`, then `sessions`, so tms opens in the contexts
view, and `ctrl+t` flips between the two. A config that sets `views` decides for itself. This
opens in the sessions view, and `ctrl+t` flips to the contexts view and back:

```json
{ "views": ["sessions", "contexts"] }
```

With a single view, `ctrl+t` does nothing and its hint leaves the footer.

To go straight to a view instead, bind `sessionsView` or `contextsView` under `keys`. They are
unbound by default:

```json
{ "keys": { "sessionsView": ["meta+1"], "contextsView": ["meta+2"] } }
```

A key for a view that isn't in `views` does nothing. In the search input, keys that type a
character go into the query, so only bindings like `meta+2` switch from there.

### Contexts view

The contexts view, `contexts` in `views`, shows sessions under the [contexts](#contexts) they are
members of. Each context is a heading, indented under the one it sits in. A heading shows the
context's title first, then ` · ` and its context key, dimmed (`Quota rules for the harvesters ·
Spice quotas`); a context with no title shows its context key alone. When a heading does not fit,
the context key and the ` · ` before it go first, whole, and only then is the title cut at its end,
with `…`. A heading's text is bold and has a colour of its own, `theme.heading`, so headings are
told from sessions before either is read; where the rolled-up state is one whose colour is set on
the text of its rows, as `waiting`'s is, the heading has that state's colour instead, folded or
not. Sessions in no context come after all the headings, with no heading of their own.
Only contexts with a member in them or in a context inside them get a heading, so archived ones are
never shown. A heading keeps its row even with one member.

The picker opens with every heading folded except those above the session you are in, so that its
row is on screen, when that session is inside the [scope](#scope). From a session in no context, every heading is folded, and so it is with no
session to start from, as outside tmux, where the cursor starts on the first row. What you
unfolded last time is not remembered: the folds change when the picker opens, when you fold or
unfold a heading, and when a completed move unfolds the headings on the way to its destination (see
"Moving a session"), and at no other time, so a session created from the picker unfolds nothing.

Each heading shows the rolled-up state of everything under it, folded or not: the most urgent
[agent state](#agent-state) found there, with its age where that state shows one, and then the
number of subagents running under it, when there are any (`! 3m 5`). Session rows show their own
state as everywhere else.

On a heading, `l` (or `tab`, `right`) and `enter` fold it when it is unfolded and unfold it when it
is folded. `h` (or `left`) folds an unfolded heading; on a session or a folded heading it moves the
cursor up to the heading that holds it. Folding a heading hides the rows under it and adds the
number of sessions under it at the end of the heading (`▸ Arrakis (3)`), which is never cut; its
state stays on the row.
The folds are kept while you switch to another view and back.

#### Scope

The view has a scope: one context, or everything. `L` (`keys.narrow`) narrows it to the context
under the cursor: on a heading, that heading's context; on a session, the context it is a member
of. Narrowed, the view shows that context's own sessions and the contexts inside it, starting at the
left edge, with no row for the context itself, and the cursor goes to the first row. `H`
(`keys.widen`) widens it one level, from a top-level context to everything, with the cursor on the
heading of the context just left. `0` (`keys.resetScope`) goes straight to everything, with the
cursor on the top-level heading that held the scope. None of the three folds or unfolds a heading.
They do nothing in the sessions view, which always lists every session, nor while there is a query,
also one left in place after `esc` closed the input: in the input they are typed into the query.
They also do nothing where they would change nothing, as `L` on a session in no context, or `H`
and `0` at everything. Nothing else moves the scope but following a match out of it (below),
moving a session out of it (see "Moving a session") and creating a context outside it (see
"Creating a context"). A
session created while the view is narrowed is in no context, so it is not on screen until `0`. When the context of the scope goes while the picker is open, for example
when its last session is killed, the view moves up to the nearest context above it that is still
shown.

The scope is remembered, in the store, until a scope key, a match followed out of it, a session
moved out of it or a context created outside it moves it: the picker opens in
the scope it was left in, after closing it, restarting tmux or restarting the machine, whatever
session it is opened from. It does not follow the session you are in. If the session you are in is
inside the scope, the headings above it are unfolded and the cursor is on it; if it is outside the
scope, in no context, or there is none, every heading is folded and the cursor is on the scope's
first row. A change of context key with `tms context rename` carries the scope along: a scope that
is the renamed context, or one inside it, is that context under its new path the next time the
picker opens. When the remembered context is no longer shown, because it was archived or cleared, or
moved, which the scope does not follow, the picker opens on the nearest context above it that is
shown, or on everything. That fallback is not remembered: if the context is shown again, it is the
scope again. A scope key moves the scope from what is on screen, so `H` from a fallback goes
one level up from the context shown.

The title of the view says the scope. At everything it says nothing. Narrowed, it shows the path to
the scope in context keys, written as on the command line, then ` · ` and the scope's title when it
has one: `Atreides / Arrakis · Spice operations`. When the two do not fit, the scope's title is cut
at its end first, and goes with its ` · ` when none of it is left; only then is the path cut, from
its start, so the scope's own context key is the last to go. Narrowed, the title also counts the
sessions outside the scope that need attention, those in no context too, as in
`Atreides · 2 outside need you`, whether or not `sessions.pinNeedsMe` is on; with none there is no
count. The path and the scope's title give way to the count, and with no room left for the path the
count stands alone; only a pane too narrow even for that cuts the end of the count.

`/` filters the view, with the same query as the sessions view, so it carries over when you switch between
the two. The query is matched against each heading's title and its own context key, each on its own,
and each session's name, the way the sessions view matches it. A context key the row has no room for
is still matched. A heading that matches stays with everything under it; a session that matches
stays with the headings above it; nothing else is shown. Kept headings show their rolled-up
state and counts as before, and the rows stay in the view's order. While there is a query every kept
heading is shown unfolded, and clearing it (`esc`) brings back the folds you had. In the search
input, `enter` switches to the session under the cursor and does nothing on a heading; creating a
session from a query stays a feature of the sessions view.

Narrowed, the query looks inside the scope, and shows only that when it finds something there. When
nothing inside the scope matches, it shows the matches from all contexts, with the sessions in no
context after them, under a first line that reads `no match in Atreides · all contexts shown`. That
line is not a row: the cursor never rests on it. The scope has not changed: the title still shows
it, and clearing the query brings back the scope's rows, folded as they were. A query that matches
nothing anywhere shows no rows and no line. Switching to a session outside the scope, which only the
matches from all contexts put on screen, resets the scope to everything, so the picker next opens on all contexts.
Switching to a session inside the scope leaves it as it is, and so does any switch made from the
sessions view, wherever the session is: going there to answer an agent waiting elsewhere is a visit.

The view has one order, alphabetical at every level, so that a row is where it was last time. Under
a heading, its own sessions come first, in alphabetical order, and then the headings inside it,
each by the text it shows: its title, or its context key when it has none, in full and not as cut
for the row. Two headings that show the same title go by their context keys. Upper and lower case
are not told apart, and numbers are ordered as numbers, so `Planning 9` comes before `Planning 10`.
At the top, the sessions in no context come after the headings. Nothing moves for a session's
state: a session that needs you keeps its place, and so does the heading holding it; the colour and
the mark of the state show it. The sort key (`s`) does nothing here and is not offered in the
footer, and the view's title shows no sort order; the sessions view keeps the order it had.

It is the view tms opens in by default. With no store, or no session in any context, it lists every
session with no heading. The picker reads the store whenever it exists, for what it remembers, and
reads contexts from it only when `contexts` is among `views`. Opening the picker never creates the
store; changing something it remembers, such as showing the preview, does. This opens in the sessions view and keeps the contexts
view one `ctrl+t` away:

```json
{ "views": ["sessions", "contexts"] }
```

#### Selecting sessions

`space` (`keys.toggleSelection`) on a session selects it, and `space` again takes it out of the
selection. A selected session has the mark `●` in front of it, and the title of the view says
how many are selected for as long as any is: `3 selected` at everything, and after the scope when
narrowed, as in `Atreides · 3 selected`, before the count of sessions outside the scope that need
attention. Like that count, it is never cut. It counts every selected session, also those that a
fold, the query or the scope keeps off screen.

The selection stays while you look for the next session: through a change of query, folding and
unfolding, and narrowing, widening and resetting the scope. A selected session that is renamed
stays selected, and one that ends drops out of the selection and the count. The selection is kept
only while the picker is open, and is not among what the picker remembers.

The selection ends when a move or a create completes, when you switch to the sessions view, and when the
picker closes. `esc` clears
it first: with sessions selected, `esc` leaves nothing selected and the picker open, and only the
next `esc` clears the query or closes the picker. `esc` in the search input still only closes the
input, and keeps the query and the selection; `q` and `^c` close the picker whatever is selected.

`space` does nothing on a heading, since a context is never selected, nor in the sessions view. In
the search input it is typed into the query like any other character; with a query left in place,
it selects.

With sessions selected, `m` moves all of them, wherever the cursor is, also on a heading (see
[Moving a session](#moving-a-session)). `esc` in the destination step goes back with the selection
kept.

#### Moving a session

`m` (`keys.move`) on a session opens the destination step, which lists where the session can go.
The rows of the view give way to a list of every context that is shown, whatever the scope, the
query and the folds: each a heading as the view draws it, indented under the one it sits in, all
unfolded and so with no count, and no session among them. Above the headings is one more row, `no
context`. The title of the pane says which session is moved, as in `move impl-quotas to`, and the preview,
when it is shown, stays on that session. The cursor starts on where the session is: on the heading
of the context it is a member of, or on `no context` for a session in none.

With sessions selected, `m` opens the step for all of them, whatever row the cursor is on, also a
heading. The step is then about the last one selected: with one selected the title says which
session, as above, and with more it counts them, as in `move 3 sessions to`. The preview stays on
the last one selected, and the cursor starts on where that one is. `enter` moves every selected session into
the context under the cursor, or releases every one of them for `no context`, and a selected
session that ended in the meantime is left out.

The keys that move the cursor move it over these rows. `enter` moves the session into the context
under the cursor, as `tms context adopt` does, or out of its context for `no context`, as `tms
context release` does. A session that is already where the cursor is stays as it is. `esc` goes back
to the contexts view as it was, with its scope, folds, query and cursor, and `q` and `^c` close the
picker. `/` filters the rows, as below. No other key does anything in the step. `m` does nothing in
the sessions view, which has no headings to show where a session is.

With nothing selected, `m` on a heading opens the same step for moving its context, with its members,
the contexts inside it and its title. The title of the pane says which context is moved, by its title
or, with none, its context key, as in `move Arrakis to`, and the preview, when it is shown, is empty.
The first row is `top level` in place of `no context`, and the context itself and the contexts inside
it are not listed. The cursor starts on where the context is: on the heading of the context it sits
in, or on `top level` for a top-level context. The keys and the filter are those of the step for a
session, and the filter keeps `top level` when what is typed matches those words. `enter` moves
the context under the context of the row under the cursor, or to the top level for `top level`, as
`tms context move` does. On the row the step started on, where the context is now, `enter` moves
nothing and goes back to the contexts view as `esc` does.

The first line of the pane, above the rows, says what is in the way at the row under the cursor, and
is empty when nothing is. Where a shown context already has the moved context's key, the row is dim
and the line reads `"Fremen / Arrakis" already exists`: tms does not merge two contexts, so `enter`
does nothing there. Where only an archived context has that key, the line reads
`replaces the archived context "Fremen / Arrakis"`, and `enter` clears the archived context, with the
contexts inside it and their context history, and moves the context, as `--replace-archived` does.
What the step knows is as old as the picker's last read of the store, and the store decides again
on `enter`: a context that turned up in the way since, or an archived one that got a member, stops
the move with `"Fremen / Arrakis" already exists` in the footer, and nothing changes.

`/` (`keys.search`) opens an input in the footer, and what is typed there filters the rows of the
step. The filter is the step's own: it starts empty whatever the query of the contexts view, and
that query is as it was when the step is left with `esc`. A heading matches on its context key or on
its title, as in the contexts view. One that matches is kept with the headings inside it and the
headings above it, and `no context` is kept when what is typed matches those words. Session names
take no part, so a context is not kept for a member that matches. After each change the
cursor is on the first row that matches, never on a heading kept only for what is inside it; when
nothing matches, the step says `no match` and `enter` does nothing.

In the input, `enter` moves the session or the context to the row under the cursor, `^n` and `^p` move the
cursor, `^c` closes the picker, and `esc` closes the input and keeps the filter, which the footer
then shows with `esc clears`. With a filter left in place, the keys of the step work on the rows it
keeps, and `esc` clears it: all rows are back, with the cursor on the row it started on. The next
`esc` leaves the step.

After the move the picker is back in the contexts view, with the cursor on the session in its new
place, or on the last one selected, and nothing selected. The headings on the way to the destination are unfolded, and those that were unfolded stay
so. A query left in the view is cleared. When the destination is outside the scope, the scope is
reset to everything, and that is remembered like a scope key's change; `no context` is outside
every narrowed scope. A move inside the scope keeps it. When the move takes the last member out of
the context of the scope, that context is archived and the view moves up as it does when a context
goes. The scope is then reset only when the destination is outside the context the view moved up
to; when it is inside, what is remembered is left as it was. A move that fails stops at the
session it failed on: the picker is back in the contexts view, with the reason in the footer and
the selection kept. For one session it changes nothing, and the view is as it was before `m`. Of
several selected sessions, those moved before the failure stay moved and are shown in their new
place, still selected, and `m` again moves the rest.

#### Creating a context

`c` (`keys.newContext`) creates a context for the session under the cursor, or, with sessions
selected, for all of them, wherever the cursor is, also on a heading. The new context is created
inside the context that the last selected session is a member of, so its heading will be beside where
that session was; for a session in no context it is at the top level. With nothing selected, `c` does
nothing on a heading, since a context is never created without a member, and it does nothing in the
sessions view. In the search input `c` is typed into the query; with a query left in place it works
as without one.

`c` asks two things in the footer, one after the other. First the context key, in a prompt that says
where it goes, as in `new context in Atreides / Arrakis →`, or `new context at the top level →`. The place
is fixed when `c` is pressed. The prompt takes one context key with the spaces around it
dropped, not a path, and an empty text does nothing. While you type, a line beside the prompt says
what is wrong with the context key, from the first key, before `enter`:

- A text that cannot be one context key, such as `A / B`, has a line that says why, and `enter`
  does nothing under it.
- A context key that a context in that place already has, and that is shown, has a line that says
  so, as in `"Atreides / Arrakis" already exists`, and `enter` does nothing under it. Putting
  sessions into a context that exists is a move, and `m` does that.
- A context key that an archived context in that place has: `replaces an archived context`.
  `enter` under this line goes on to the title, and the line stays beside the title prompt. `enter`
  at the title then clears the archived context, with its title, the contexts inside it and their
  context history, and creates the new context in its place, with nothing of what the archived one
  had. Without the line on screen nothing is ever cleared. Only a create from the picker replaces
  an archived context: `tms context adopt` into an archived context still brings it back, as it was.

`enter` on a context key goes on to the title,
in a prompt that shows the whole path of the new context, as in `title for Atreides / Arrakis / Sietch
→`. The title may be left empty. `esc` and `^c` at either prompt cancel the whole create: no context is
created, and the selection, the query, the folds and the cursor are as they were. Text can be pasted
into both prompts.

`enter` at the title creates the context, at the place the first prompt showed, with the title when
one was typed, and the sessions become its members, as `tms context adopt` would make them. A title
that is not one line of printable text keeps the prompt open with a line that says why. Of the
selected sessions, only those still there are adopted: one that ended while the prompts were open is
left out without a word, and with none left nothing is created. The place stays the one the prompt
showed, also when the session that decided it has ended.

After the create the picker is back in the contexts view, with the cursor on the last selected
session under the new heading, and nothing selected. The headings on the way to the new context,
and its own heading, are unfolded, and a query left in the view is cleared. When the new context is
outside the scope, the scope is reset to everything, and that is remembered like a scope key's
change; a create inside the scope keeps it. A create that fails changes nothing: the prompt goes
back to the context key, as typed, with a line that says why, and the selection, the query, the
folds, the cursor and the scope are as they were.

What the picker knows is as old as its last read. When the store finds the context key taken all
the same, because something outside the picker changed it while the prompts were open, nothing is
created, the view is read again and the prompt goes back to the context key: with
`"Atreides / Giedi" already exists` for a context that has a member now, also one that was under
the line `replaces an archived context` when `enter` was pressed, and with
`replaces an archived context` for one that is archived now, to be confirmed with another `enter`.

#### Editing a context from its heading

`r` (`keys.rename`) on a heading asks what to edit of its context, in the footer: `rename Arrakis:
(k)ey/(t)itle`, with the context key of the heading. It asks the same on every heading, with a title
or without, and with a query in place too. `k` edits the context key and `t` the title. `esc` and
`^c` leave the choice, and
every other key does nothing there. `k` and `t` are part of the question and are not set under
`keys`. On a session, `r` renames the session as it does in the sessions view.

`t` opens a prompt filled in with the title the context has, as in `title of Atreides / Arrakis →
Spice quotas`, and empty for a context with none. `enter` saves what is typed, as `tms context
title` does, with the spaces around it dropped; an empty text removes the title. A text that cannot
be a title, such as one with a control character, keeps the prompt open with a line that says why.
Confirming the title the context has changes nothing, and `esc` and `^c` leave the prompt with
nothing changed. Text can be pasted into the prompt.

`k` opens a prompt filled in with the context key, as in `context key of Atreides / Arrakis →
Arrakis`. `enter` changes the context key, as `tms context rename` does, with the spaces around it
dropped. Everything inside the context stays as it is: its sessions, the contexts inside it, its
title and its context history, and the headings under it are as unfolded as they were. When the
scope is the renamed context or one inside it, it follows the rename, on screen and in what the
picker remembers. An empty text does nothing. Confirming the context key the context has changes
nothing, and `esc` and `^c` leave the prompt with nothing changed. Text can be pasted into the
prompt.

While you type, a line beside the prompt says what is wrong with the context key, from the first
key, before `enter`:

- A text that cannot be one context key, such as `A / B`, has a line that says why, and `enter`
  does nothing under it.
- A context key that a context beside it already has has a line that says so, as in
  `"Atreides / Caladan" already exists`, and `enter` does nothing under it. Context keys are compared exactly, so `caladan` is not taken
  by `Caladan`.
- A context key that an archived context beside it has: `replaces an archived context`. `enter`
  under this line clears the archived context, with the contexts inside it and its context history,
  and renames, as `tms context rename --replace-archived` does. Without the line on screen nothing
  is ever cleared.

What the picker knows is as old as its last read. When the store finds the context key taken all
the same, because something outside the picker changed it, the view is read again and the prompt
stays open: with `"Atreides / Giedi" already exists` for a context that is shown now, and with
`replaces an archived context` for one that is archived now, to be confirmed with another `enter`.

After the change the picker is back in the contexts view with the cursor on the heading, wherever
its new text sorts it. The headings above it are unfolded, and those that were unfolded stay so; the
heading itself is as unfolded as it was. A query left in the view is cleared. When the heading is
outside the scope, the scope is reset to everything, and that is remembered like a scope key's
change. A heading inside the scope keeps it, and so does a scope that is the edited context or one
inside it, which only a query that showed all contexts puts the heading on screen from: the view is
then that context, and the cursor is on its first row. A cancelled edit, and one that changes
nothing, leaves the query, the folds and the scope as they were. When the context is gone by the
time `enter` is pressed, because something outside the picker changed it, the prompt closes with the
reason in the footer.

After a context is moved, the cursor is on its heading in its new place, and the headings above it
are unfolded. The context is folded or unfolded as it was, and so is each context inside it. A query
left in the view is cleared. The scope is reset to everything, and that is remembered, when the new
place is outside the scope, and when the scope was the moved context or one inside it, which a query
that shows matches from all contexts can lead to. A move the store refuses, such as one to where a
context with the same context key is shown, changes nothing, with the reason in the footer.

### New sessions

`n` (`keys.newSession`) opens a name prompt in the footer, in any view. In the sessions view it
starts with the search query when one is set. The prompt shows where the session will start:

```
 new session in ~/repos/dune/arrakis → caladan▌   enter create · esc cancel
```

Enter creates it, Esc cancels. The name is trimmed but not otherwise changed: a name with `.` or
`:`, or one that already belongs to a session, gets an error and the prompt stays open. Two options
decide the rest:

```json
{ "newSession": { "directory": "~", "startIn": "highlighted", "switch": false } }
```

- `startIn`: `"default"` (the default) starts in `directory`. `"highlighted"` starts in the
  highlighted session's directory; on a heading, that of the first session under it; with nothing
  highlighted, `directory`. If that directory is gone, tmux falls back to its own default.
- `switch`: `true` (the default) closes tms and switches to the new session. `false` keeps tms open
  with the cursor on it, clearing the search so it shows. A new session is in no context, so in a
  contexts view narrowed to a context it is not on screen, and the cursor is on the first row; `0`
  shows it.

Enter on a query that matches nothing still creates a session from the query, as before: the name
is sanitised, it starts in `directory` and tms always switches. `startIn` and `switch` don't apply.

### Resolvers

Resolvers decide the state actually recorded when a hook reports one. They're keyed by the reported
state and run in order; the first to print a state decides:

```json
{
  "agent": {
    "resolvers": {
      "done": [{ "source": "claude-code", "command": "~/.config/tms/resolvers/question.sh" }]
    }
  }
}
```

A resolver runs via `sh -c` with the hook's payload on stdin and `TMS_STATE`, `TMS_PREVIOUS_STATE`,
`TMS_PANE` and `TMS_SOURCE` set. It prints `waiting`, `done`, `running`, `idle` or `clear`, or nothing to
leave the decision to the next one. A non-zero exit, a timeout (`timeoutMs`, default 2000) or
other output also moves on, and is logged to `$XDG_STATE_HOME/tms/resolvers.log`
(`~/.local/state/tms/resolvers.log`). Try one with a saved payload, without recording anything:

```sh
tms agent status done --source claude-code --check < payload.json
```

## Session metadata

Scripts can attach values to a session as they learn them, such as the ticket a session was
started for and, later, the PR it produced. The values are plain strings stored in the session's
tmux options under `@tms_meta_`: `ticket` lives in `@tms_meta_ticket`. They follow the session
through renames, disappear with it, and are loaded into the picker's snapshot (`Session.meta`) for
features that will use them, such as custom naming.

```sh
tms meta set ticket 0388                      # on the caller's session
tms meta set house "harkonnen of giedi prime" --session review-0388-crawl-floor-three-loot
gh pr view --json number -q .number | tms meta set pr -   # - reads the value from stdin
tms meta get pr                               # prints it; exits 1 when unset
tms meta list [--json]                        # key=value per line, or a JSON object
tms meta list --all [--json]                  # every session: session<TAB>key=value
tms meta unset pr
tms meta clear                                # removes every tms value of the session
```

Keys are lowercase letters, digits and underscores, starting with a letter, at most 64 characters.
Values are single-line and non-empty. Outside tmux, `--session <name>` is required. Anything else
that sets an option under the prefix, like `tmux set-option -t loot @tms_meta_pr 412`, is read the
same way, and tmux formats can read the values back: `#{@tms_meta_ticket}` in a status line.

## Session id

tms gives each session an id of its own, a UUID in the session option `@tms_id`, so that what it
remembers about a session survives a rename. Sessions tms creates carry one from the start; any
other session gets one the first time tms needs it. tms never changes an id once set.

Copying the option to a second session (by hand, or with a script that copies all options) makes
two sessions share an id. tms never picks one of them: anything that looks sessions up by id, or
asks for the id of one of the two, fails and names both, until you unset the option on one of them.
tms gives that one a new id when it next needs one:

```sh
tmux set-option -u -t '=impl-quotas-copy:' @tms_id
```

Only a session's own `@tms_id` counts. One set for the server, globally, or on a window or pane is
ignored, although tmux formats such as `#{@tms_id}` show it.

## Contexts

A context is a heading that sessions are grouped under, and a context can sit inside another. It
is addressed by its context key, and can have a title: one line that says what it is about.
tms keeps contexts and their members in its store (`$XDG_STATE_HOME/tms/tms.db`, or
`$TMS_STATE_PATH`), keyed by the session id, so a renamed session stays a member.

```sh
tms context adopt "Atreides / Arrakis / Spice quotas"           # adopt the session you are in
tms context adopt "Atreides / Arrakis" --session review-quotas  # adopt another session
tms context title "Atreides / Arrakis / Spice quotas" "Quota rules for the harvesters"
tms context release --session scratch                           # take a session out of its context
tms context move "Spice quotas" --under "Atreides / Arrakis"    # put a context inside another
tms context move "Atreides / Arrakis / Spice quotas" --top      # make it a top-level context
tms context move "Atreides / Arrakis" --under "Fremen" --replace-archived  # ... where an archived context has its context key
tms context rename "Atreides / Arrakis" "Dune"                  # change a context key
tms context rename "Atreides / Arrakis" "Giedi" --replace-archived  # ... one an archived context has
tms context clear archived "Atreides / Caladan"                # clear an archived context
tms context clear archived                                      # clear every archived context
tms context clear archived --unused-days 30                     # only those unused for over 30 days
tms context list                                                # the contexts as a tree, with their members
tms context list --json                                         # the same as { "contexts": [...] }
```

```
Atreides
  Arrakis
    Spice quotas — Quota rules for the harvesters
      - impl-quotas
  Caladan (archived)
```

Each level is indented two spaces; members follow their context as `- <session name>`, before its
inner contexts. A context with no member in it or in any context inside it is archived. An empty or
missing store prints nothing, and listing never creates the store.

A path is context keys separated by `/`; spaces around each context key are trimmed, so
`Atreides/Arrakis` is the same path. A context key cannot contain `/`, be empty, start with `--`,
or hold a control or invisible character. Adopting creates the levels of the path that don't exist
yet, so there is no separate step to create a context. A session is a member of one context at a
time: adopting it again moves it, and the context it left stays. Adopting prints nothing; a bad
path or a missing session is refused, and then the store is not changed.

`tms context title` sets the title of a context on any level, and the list shows it after the
context key, following ` — `. The text is trimmed, and an empty text clears the title. It must be
one line: a line break, a tab, or any other control or invisible character is refused, a trailing
one too. The path must exist: setting a title creates no levels. It prints nothing; a refusal
changes nothing. An archived context keeps its title, and has it again when a session is adopted
into it.

`tms context release` takes a session (the caller's, or the one given with `--session`) out of its
context, back to no context. The context it left stays, archived if no member is left in it or in
any context inside it. A session that is in no context is not an error: releasing it prints nothing
and exits 0, so a script can call it without checking first. A missing session is refused.

`tms context move` puts a whole context inside another (`--under "<path>"`), or at the top level
(`--top`); exactly one of the two is given. Its members, its inner contexts and its title go
with it. Levels of the destination that don't exist yet are created, as in adopting. A move is
refused, with nothing changed and nothing created, when the context does not exist, when the
destination is the context itself or lies inside it, or when the destination already holds a
context with the same context key: tms does not merge two contexts. Moving a context to where it
already is changes nothing. It prints nothing.

With `--replace-archived`, an archived context with the same context key at the destination no
longer stops the move: it is cleared first, with every context inside it and their context history,
as `tms context clear archived` clears it, and the move is made. Nothing is printed about the
clear. Without the flag the refusal says that the context in the way is archived, and which flag
clears it. A context in the way that is shown is refused with the flag too, and so is one that
holds the context to move, archived or not: clearing it would clear what is moved. Archived means
here what it means to a clear (below). With nothing in the way, the flag changes nothing. It may
stand anywhere after `move`.

`tms context rename` gives the context at the path another context key: `"Atreides / Arrakis"`
with `"Dune"` becomes `"Atreides / Dune"`. Its members, its inner contexts, its title and its
context history stay as they are, and are found under the new path. The second argument is one
context key and not a path, with the rules for a context key given above. A rename is refused, with
nothing changed, when the context does not exist, or when another context beside it already has
that context key, archived or not. A rename to the context key the context has changes nothing.
Upper and lower case count: `Arrakis` and `arrakis` are two context keys, so that rename is carried
out. It prints nothing.

With `--replace-archived`, an archived context that has the new context key no longer stops the
rename: it is cleared first, with every context inside it and their context history, as
`tms context clear archived` clears it, and the rename is carried out. Nothing is printed about the
clear. Without the flag the refusal says that the context in the way is archived, and which flag
clears it. A context in the way that is shown is refused with the flag too: tms does not merge two
contexts. Archived means here what it means to a clear (below): no member is left in the context or
in any context inside it, of those tms still holds. With nothing in the way, the flag changes
nothing. It may stand anywhere after `rename`.

Nothing in tms runs when a session ends, so every `tms context` command first forgets the
memberships of sessions that are gone. Inside tmux, with no tmux server running, every session is
gone, so a tmux server restart archives every context. Outside tmux, a missing server on the default
socket forgets nothing, since the sessions may be on another socket; neither does a missing tmux.
Contexts themselves are kept, and a session adopted into the same path makes one active again. A
command that fails or is refused forgets nothing either, and `tms context list` writes to the store
only when a session is gone. If two live sessions carry the same session id, every `tms context` command stops,
naming them, before the store is changed.

### Context history

tms records the agent sessions that run in members of a context. Two commands take the report that
an agent session started or ended in a pane, with the tms mod's payload (below) plus `cwd`, the
agent session's working directory. The tms mod calls them when its agent session starts and ends,
and for the new agent session after a `/clear`; hook-only agent sessions are not recorded:

```sh
tms agent start < payload.json   # an agent session started in this pane (--pane <id> for another)
tms agent end < payload.json     # ... and ended
```

When the pane's session is a member of a context, tms records the agent session by its
`session_id`, with its `cwd` and its `config_dir` (empty text when missing), and the session's id
and name, and marks it active in that context now. A start and an end write the same thing: the first time an agent session is
recorded in a context is kept, and its last active time moves on. The context counts as used at
that moment. Nothing is recorded for a session in no context, for a payload without a
`session_id`, or when the store does not exist yet: these commands never create it, and they do not
open it when it is missing. They are called from an agent harness, so they always exit 0 and
print nothing; problems go to `resolvers.log` in the state directory.

A start also keeps `cwd` on the pane as `@agent_cwd`, whether or not the session is a member, so
that adopting the session later knows the directory. `tms agent end` leaves it as it was;
`tms agent status clear` removes it with the other `@agent_*` options.

Adopting a session records context history too, at the moment of the adoption:

- The agent sessions running in the session now are recorded under the session's current name. They
  are the panes the mod reports for (`@agent_session`), except those whose foreground command is a
  shell in `agent.ignoreWhenPaneRuns`. The directory is the pane's `@agent_cwd`, or its current path
  when that is empty. A pane only hooks report for has no agent id and is not recorded.
- When the session leaves another context, the running ones were active there until now.
- A session brings its past with it: every agent session recorded for the session joins the history
  of the context it is adopted into. One that never ran there has no last active time.
- The running ones are active in the context joined now.

The context left keeps its context history. Adopting a session into the context it is already in
only moves the last active time of the running ones. Releasing and moving record nothing.

`tms context history` lists the context history of a context and of every context inside it, also
once its sessions are gone and the context is archived:

```sh
tms context history "Atreides"          # grouped under each context's path
tms context history "Atreides" --json   # the same as { "entries": [...] }
```

```
Atreides / Arrakis / Spice quotas
  7c9e6679-7425-40de-944b-e07fc1f90ae7  impl-quotas  ~/sietch  ~/.claude  2026-11-30 09:05
Atreides / Caladan
  8d0f7780-8536-41ef-a55c-f18ad2a01bf8  discover-quotas  ~/sietch  ~/.claude  never
    earlier in: Scratch
```

Each line is one agent session in one context: its agent id, the session's name when it was last
recorded, its directory and config directory (`-` when empty), and when it was last active in that
context, in local time, or `never` when it was brought along and never ran there. A line under it
lists the contexts it was recorded in earlier, oldest first, wherever they are in the tree. An agent
session recorded in two contexts inside the path is listed once for each. Entries are ordered by
context, then the latest active first. In JSON, each entry has `agentId`, `directory`, `configDir`,
`session`, `context` and `pastContexts` (paths as lists of context keys), and `lastActive`
(ISO 8601, or `null`). A context with no context history prints nothing; a path that does not exist
is refused, and listing never creates the store.

### Clearing

Nothing is forgotten on its own: an archived context stays in the store, with its title and
context history, until it is cleared. `tms context clear` does that, and there are other ways, each
asked for: `tms context rename` and `tms context move` with `--replace-archived` clear an archived
context that has the context key the renamed context is given, or that is in the way of the moved
one (above), and in the picker so does a move, a rename or a create confirmed under the line that
says it replaces an archived context (see "Moving a session", "Editing a context from its heading"
and "Creating a context").

```sh
tms context clear archived "Atreides / Caladan"          # prints each path it cleared
tms context clear archived "Atreides / Caladan" --json   # the same as { "cleared": [["Atreides", "Caladan"]] }
tms context clear archived                               # clears every archived context
tms context clear archived --unused-days 30              # only those unused for more than 30 days
tms context clear archived "Atreides" --unused-days 30   # the same, at the path and inside it
```

`tms context clear archived "<path>"` removes the context at the path and every context inside it,
with their titles and context history, and prints the path of each one it cleared, one per
line, in the order the list uses. The keyword `archived` comes before the path, so a context with
the context key `archived` is cleared with `tms context clear archived archived`. An agent session
recorded only in the cleared contexts is cleared too, so a session adopted later does not bring it
along; one also recorded in another context stays in that context's history. The contexts the
cleared one sits in are left as they are, also when nothing is left inside them.

The clear is refused, with nothing changed, when the path does not exist, or when the context or
any context inside it still has a member. A member counts while tms still holds it. tms cannot tell
which sessions are live only outside tmux with no server on the default socket, or with no tmux on
the PATH: then it keeps every membership, and refuses. Otherwise it first drops the memberships of
sessions not on the server it asks, and outside tmux that server is the one on the default socket,
so a context whose sessions run on another socket is cleared. Run it inside tmux, on the server that
holds the sessions. Clearing never creates the store.

`tms context clear archived`, with no path, clears every context that has no member, in itself or
in any context inside it, in the same way, and prints the paths it cleared in the same form. It
never refuses over members: a context with a member stays, with the contexts above it. Members
count as they do for a path: a membership is kept or dropped in the same cases. With nothing to clear, or no store, it prints
nothing (`{ "cleared": [] }` with `--json`) and exits 0.

`--unused-days <n>`, with or without a path, clears only the contexts in which nothing has been
recorded for more than `n` days, a whole number, 0 or more. Each context is judged by the last thing
recorded in it, not in the contexts inside it, and it is cleared only when every context inside it is
cleared too: an old context that holds a newer one stays. A path is refused as without the flag, and
then may clear only some of the contexts at and inside it, or none, which prints nothing
(`{ "cleared": [] }` with `--json`). A session ending is not recorded, because no part of tms runs
then: a context whose last member ran for weeks with nothing recorded counts as unused from its last
record, not from when that member ended.

## Agent state

Coding agents report their state per tmux pane, and the picker marks sessions with it:
`!` waiting for you (with how long, and the name in red), `✓` done, `⋯` running, `·` idle (up, with nothing to read).

A pane **needs you** when it is waiting or done and not yet seen. The sessions with such a pane
are pinned on top of the sessions view, in the order of their most urgent pane: waiting before done, the
one waiting longest (or finished longest ago) first. The other sessions follow in the chosen sort,
and their agent state plays no part in it. The contexts view pins nothing: its rows keep their
alphabetical order, and the colour and the mark of the state show a session that needs you, and the heading
holding it. While you search, the best match comes first as usual. Switching to a pinned session
lands on the pane that needs you, in whichever window it is, and marks that pane seen. Turn pinning
off with:

```json
{ "sessions": { "pinNeedsMe": false } }
```

`tms next` goes straight to the pane that needs you most, without opening the picker: the session,
the window and the pane. Pressed again, it goes to the next one on the list, so it reaches every
pane that needs you and wraps around. When nothing needs you it stays put and says so in the tmux
message line. Bind it to a key (`tms agent setup` prints the line too; tms doesn't edit your tmux
config):

```tmux
bind-key N run-shell 'tms next'
```

With two clients attached, it switches the one whose key was pressed. Outside tmux it attaches to
the pane in this terminal, like the picker.

### Status bar

tms can keep a summary of the panes that need you in the global tmux option `@tms_status`, for
the status line. It is off by default:

```json
{ "statusBar": { "enabled": true, "format": "{waiting} {done}" } }
```

Then show it in your tmux config (tms doesn't edit it; `tms agent setup` prints the line too):

```tmux
set-option -g status-right '#{@tms_status}'
```

or add `#{@tms_status}` to the `status-right` or `status-left` you already have. With two panes
waiting and one finished turn you haven't looked at, the default format shows `!2 ✓1`, each in
its state's colour; with nothing needing you it shows nothing. In `format`, `{waiting}`, `{done}`,
`{running}` and `{idle}` become the state's icon and pane count (nothing when zero), `{next}` the
session `tms next` would go to, and other text stays. Counts cover every session on the server.

tms rewrites the option when an agent's state changes, when a switch shows you a finished pane
you hadn't seen (with the seen hooks below), and after the picker or `tms next` switches you. The
picker also rewrites it when it opens, if it is stale. A status refresh only reads it and starts
no process. `tms agent summary` rebuilds it by hand and prints it; with the status bar off it
removes a left-over value.

`✓` means "finished, and you haven't looked yet". Once you have seen the pane, the same `done`
shows as `·` idle. A pane counts as seen when tms switches you to it, and when `done`
is reported while the pane is already on screen: the active pane of the active window of an
attached session. tms notes this in the pane option `@agent_seen` and never rewrites the recorded
state; the next state change removes the note. `waiting` stays `!` whether you have seen it or
not. For switches made with tmux itself, add these lines to your tmux config (`tms agent setup`
prints them too). They mark the pane that becomes visible when you change session, window or
pane, or attach. They are plain tmux commands that start no process, and each uses a numbered
slot, so hooks you already have stay:

```tmux
set-hook -g 'client-session-changed[86]' "if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'"
set-hook -g 'session-window-changed[86]' "if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'"
set-hook -g 'window-pane-changed[86]' "if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'"
set-hook -g 'client-attached[86]' "if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'"
```

With the status bar on, use this variant instead (`tms agent setup` prints the one that fits your
config). It also keeps the summary fresh: when a switch shows a finished pane you haven't seen, it
starts `tms agent summary` in the background, guarded so a server without tms shows no error.
Every other switch still starts no process.

```tmux
set-hook -g 'client-session-changed[86]' "if -F '#{&&:#{session_attached},#{&&:#{==:#{@agent_state},done},#{!=:#{@agent_seen},1}}}' 'set-option -p @agent_seen 1 ; run-shell -b \"command -v tms >/dev/null 2>&1 && tms agent summary >/dev/null 2>&1 || true\"' \"if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'\""
set-hook -g 'session-window-changed[86]' "if -F '#{&&:#{session_attached},#{&&:#{==:#{@agent_state},done},#{!=:#{@agent_seen},1}}}' 'set-option -p @agent_seen 1 ; run-shell -b \"command -v tms >/dev/null 2>&1 && tms agent summary >/dev/null 2>&1 || true\"' \"if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'\""
set-hook -g 'window-pane-changed[86]' "if -F '#{&&:#{session_attached},#{&&:#{==:#{@agent_state},done},#{!=:#{@agent_seen},1}}}' 'set-option -p @agent_seen 1 ; run-shell -b \"command -v tms >/dev/null 2>&1 && tms agent summary >/dev/null 2>&1 || true\"' \"if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'\""
set-hook -g 'client-attached[86]' "if -F '#{&&:#{session_attached},#{&&:#{==:#{@agent_state},done},#{!=:#{@agent_seen},1}}}' 'set-option -p @agent_seen 1 ; run-shell -b \"command -v tms >/dev/null 2>&1 && tms agent summary >/dev/null 2>&1 || true\"' \"if -F '#{&&:#{session_attached},#{!=:#{@agent_state},}}' 'set-option -p @agent_seen 1'\""
```

Both variants use the same slots, so after turning the status bar on or off, load the other one
and it replaces the first. `tms agent explain` says which is loaded.

`tms agent status` with no state prints the recorded state, so a seen `done` still prints
`done`.

```sh
tms agent status running|waiting|done|idle|clear   # from the agent's hooks; no-op outside tmux
tms agent status --pane %86 waiting           # when the hook can't see $TMUX_PANE
tms agent status done --source claude-code    # names the harness, for resolvers (see above)
tms agent status running --background         # from a subagent: moves "done" on, never "waiting"
tms agent task start --id-field agent_id       # a subagent started (id from the JSON payload)
tms agent task end --id-field agent_id         # ... and ended: shown as ⋯ 2/5, ready out of started
tms agent status done --tasks-field background_tasks --tasks-type subagent  # turn end: drop subagents not listed as running
tms agent explain %86                         # what tms knows about a pane's state, and who reported it
tms agent setup                               # instructions an agent follows to wire up its harness
tms agent mod path                            # unpack the tms mod for Claude Code and print its folder
```

When a marker looks wrong, `tms agent explain [<pane>]` (default: this pane) prints what tms
knows about the pane and changes nothing:

```
pane        %86  caladan:1.0
shows       idle
recorded    done, 14 min ago
seen        yes
reporter    tms mod 0.2.0 (pid 4242, alive)
why         Spice contract drafted for House Atreides.
session     7c9e6679-7425-40de-944b-e07fc1f90ae7
directory   /home/paul/sietch
tasks       none
stale       no (foreground: claude)
seen hooks  installed
```

`seen hooks` also says whether the loaded lines are the status-bar variant, and to load them
again when they don't fit `statusBar.enabled`. `reporter` is the tms mod or the hooks. A mod whose process is gone left a stale mark, which the
next hook report replaces. `stale` is yes when the pane is back at a shell: the agent died
without clearing its marker, and the picker ignores it.

To set it up, ask your agent to run `tms agent setup` and follow it. For Claude Code it installs
the tms mod, a plugin that tms carries and that reports from inside each session (see below); for
other harnesses, and as the fallback, it wires hooks. By hand, the mod is installed with:

```sh
claude plugin install tms --marketplace "$(tms agent mod path)"   # once per Claude config dir
```

`tms agent mod path` unpacks the mod to `$XDG_DATA_HOME/tms/mod` (`~/.local/share/tms/mod`) and
prints the folder. The mod has the version of the tms that carries it. After a tms upgrade, run
`tms agent mod path` again and type `/reload-plugins` in running sessions. It was tested on Claude
Code 2.1.332.

The
state lives in the pane options `@agent_state` and `@agent_since`, so it disappears with the pane.
A marker left behind by an agent that died without clearing it is ignored once the pane is back
at a shell prompt.

### Reports from the tms mod

The tms mod runs inside a Claude Code session and reports with `--source claude-mod` and one JSON
object on stdin. Every field is optional, unknown fields are ignored, and a field that is left out
leaves its pane option as it was:

```json
{
  "v": 1,
  "mod": "0.2.0",
  "session_id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "config_dir": "/home/paul/.claude",
  "why": "Which house should hold the spice contract?",
  "tasks": ["agent-atreides", "agent-harkonnen"],
  "message": "the final message, on done only"
}
```

| Pane option | From | Value |
|---|---|---|
| `@agent_why` | `why` | one line, at most 120 characters; an empty `why` removes it |
| `@agent_session` | `session_id` | the Claude session id |
| `@agent_config_dir` | `config_dir` | the Claude config dir |
| `@agent_tasks` | `tasks` | the task log, synced to the subagents running now; `[]` ends the round |
| `@agent_mod` | `mod` | the mod's version (`unknown` without a readable payload): the mod reports for this pane |
| `@agent_pid` | | the process that ran `tms`: the Claude process |
| `@agent_cwd` | `cwd` | the agent session's directory, set by `tms agent start` only (see Context history) |

The picker's snapshot lists each session's agent panes with these values (`Session.agents`: the
pane id, the shown state, the task count, the why line, the Claude session id, the config dir and
the mod version), read in the `list-panes` call it already makes. A pane only hooks report for is
listed with no session id and no mod version.

`message` is not stored. It is there for resolvers with `"source": "claude-mod"`, which get the
whole payload on stdin.

Beside the state reports, the mod calls `tms agent start --pane <id>` when its agent session
starts (and again when the mod is reloaded) and `tms agent end --pane <id>` when it ends. After a
`/clear` it sends an end for the old agent session and a start for the new one. Their payload is
the identifying fields plus `cwd`, the directory the agent session runs in (see Context history):

```json
{
  "v": 1,
  "mod": "0.2.0",
  "session_id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "config_dir": "/home/paul/.claude",
  "cwd": "/home/paul/arrakis"
}
```

For example, a turn that ends by asking you something in plain text is reported as `done`. This
resolver records it as `waiting` when the final message ends with a question mark (it needs `jq`):

```sh
#!/bin/sh
# ~/.config/tms/resolvers/mod-question.sh
jq -r '.message // ""' | awk 'NF { last = $0 } END { if (last ~ /\?[[:space:]]*$/) print "waiting" }'
```

```json
{
  "agent": {
    "resolvers": {
      "done": [{ "source": "claude-mod", "command": "~/.config/tms/resolvers/mod-question.sh" }]
    }
  }
}
```

Check what it decides for a payload, without recording anything:

```sh
printf '%s' '{"v":1,"message":"The harvest is in.\n\nShall I send the carryall back?"}' |
  tms agent status done --source claude-mod --check
```

While a pane has `@agent_mod` and the process in `@agent_pid` is alive, `tms agent status` and
`tms agent task` calls from any other source change nothing on it, so hooks and the mod can be
active together. Once that process is gone the next report from another source takes the pane
over. `clear` removes every `@agent_*` option.

## License

Copyright (C) 2026 Juuso Elo-Rauta

tms is free software: you can redistribute it and/or modify it under the terms of the GNU General
Public License as published by the Free Software Foundation, either version 3 of the License, or
(at your option) any later version. It comes with no warranty. See [LICENSE](LICENSE).
