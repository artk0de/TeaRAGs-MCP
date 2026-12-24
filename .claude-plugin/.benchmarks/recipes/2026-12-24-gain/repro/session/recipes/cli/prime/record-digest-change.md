---
when:
  - change a line that tea-rags prime prints
  - reword or shorten the digest an agent sees at session start
  - show a date, an age or a number differently in the prime output
  - agents behave differently after an upgrade and nobody knows which line moved
  - add or remove a hint in the digest
what:
  Record every change of the text that `tea-rags prime` prints in a new file
  `docs/digest-changes/<short-name>.md` with the old line and the new line
triggers:
  - regex: 'return .*`.*\$\{'
tags: [cli_output, versioning]
paths:
  - "src/cli/prime/**"
---

# Record a changed digest line

`docs/digest-changes/hint-names-the-cli.md`:

```markdown
Old: `not indexed. Run /index`

New: `not indexed. Run tea-rags index-codebase`
```

- One file per change, in the same commit. Create the directory if it is not
  there.
- Use a real example of both lines, not a description.
- A change of code that leaves the text alone needs no file.

## Why

Every agent session starts with this text, and saved evaluations compare agents
that read it. When results moved, the changed line had to be found in the
history of five files.

## Verify

`git status` shows one new file in `docs/digest-changes/`.
