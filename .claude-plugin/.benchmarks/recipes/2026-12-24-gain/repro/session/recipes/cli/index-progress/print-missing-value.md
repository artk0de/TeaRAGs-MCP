---
when:
  - print a summary at the end of an index run
  - show a number or a name that may not be known yet
  - format optional fields for the terminal
  - a line of the report is empty or shows a dash and users ask what it means
  - print the result of a run that ended early
what:
  Print a value that is missing as `(no data)` on its own line; never as a dash
  or an empty text, and never leave the line out
triggers:
  - '?? "-"'
  - '?? ""'
  - '?? "unknown"'
check: "(no data)"
tags: [cli_output]
paths:
  - "src/cli/index-progress/**"
---

# A missing value in the terminal

```ts
const NO_DATA = "(no data)";

lines.push(`Commit: ${commit ?? NO_DATA}`);
```

- Exactly this text, with the brackets, for every type of value.
- 0 is a value and is printed as 0.
- With `--json` leave the text out and use the type of the field.

## Why

CI jobs of several teams read these lines. A dash was taken for a negative
number once, and a line that was left out moved the others up.

## Verify

Format a result without its optional fields: the number of lines stays the same.
