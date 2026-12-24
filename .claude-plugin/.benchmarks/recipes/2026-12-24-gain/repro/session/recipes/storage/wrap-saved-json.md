---
when:
  - save data of the search side as a JSON file
  - keep recent queries or user choices on disk between sessions
  - decide what a new file in the data directory looks like
  - an unknown JSON file was found in the data directory and nobody can name it
  - remember something across restarts of the server
what:
  Save a JSON file as the envelope `{ kind, revision, payload }` - kind is the
  file name without its extension, revision starts at 1, payload holds the data
  - never write the bare data
triggers:
  - "JSON.stringify("
check: "revision"
tags: [storage, versioning]
paths:
  - "src/core/domains/explore/**"
---

# The envelope of a saved JSON file

```ts
const kind = basename(file, extname(file)); // "pinned-queries"
const envelope = { kind, revision: 1, payload: queries };
```

- Exactly these three keys. A new detail goes into `payload`.
- Raise `revision` when the shape of `payload` changes.
- The reader returns `payload` and refuses a foreign `kind`.
- Files written before this rule stay as they are.

## Why

A support bundle holds these files without their names. Bare arrays from two
features looked the same, and one was restored into the wrong place.

## Verify

Save once, parse the file in a test and compare its keys, `kind` and `revision`.
