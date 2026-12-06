<!-- Scene issue body. Label: scene. This body IS the implementation plan.
     Title: what the scene does, no numbering, no "and".
     The parent chapter and the blocking scenes are GitHub relations, never
     written here. Do not repeat the chapter.
     One scene is one PR and fits one fresh session. -->

## Goal

<!-- One paragraph: what works after this scene that didn't before. -->

## Approach

<!-- The decisions the planner made: which modules change, what the
     interfaces between them look like, anything to refactor first.
     Code only where a type or shape states a decision more exactly than
     prose can.
     The scene that starts the chapter's stack begins with the line
     "Base branch: <name>". -->

## Files likely touched

<!-- A prediction, not a fence. Mark files an earlier scene creates as
     "(new in #N)". Touching a file outside this list is a deviation: go
     ahead, and explain why in the PR and the session report. -->

- `path/to/file.ts`

## Acceptance criteria

<!-- A list of Gherkin scenarios. Each describes one step at a seam in the
     code, never the interface. Refusals and error cases live here.
     One scenario means at least one test.
     A refactoring scene states the behaviour that must not change.
     Aim for about three; more usually means the scene should be split. -->

```gherkin
Scenario: [one step]
  Given [state at the seam]
  When [the unit is used]
  Then [the observable result]
```

## Chapter scenarios this scene completes

<!-- The titles of the chapter's Behaviour scenarios that pass end to end
     once this scene is done, each with its end-to-end test. "None" if this
     scene only prepares the ground. -->

## Manual checks

<!-- Optional. Only for checks a human has to do. Checkboxes are allowed
     here and nowhere else in the body. -->

- [ ] ...

## Out of scope

<!-- Required, one line is enough: what this scene leaves to its
     siblings. -->
