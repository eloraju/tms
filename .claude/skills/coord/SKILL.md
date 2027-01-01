---
name: coord
description: The older command for /chapter-master. Does the same.
argument-hint: "<chapter issue number>"
disable-model-invocation: true
---

`/coord` is the older command for `/chapter-master` and does the same.

Read `.claude/skills/chapter-master/SKILL.md` and follow it from its first
line, as if `/chapter-master` had been typed. That file is the skill's text
before Claude Code fills it in, so where it says:

- `ARGUMENTS` after a dollar sign, read: $ARGUMENTS
- `CLAUDE_SESSION_ID` in braces after a dollar sign, read: ${CLAUDE_SESSION_ID}
