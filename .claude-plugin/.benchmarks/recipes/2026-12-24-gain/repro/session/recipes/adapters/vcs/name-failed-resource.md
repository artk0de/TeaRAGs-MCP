---
when:
  - add an error class for a git or submodule problem
  - report that a file of the repository cannot be read or parsed
  - throw when a git command or a config file is broken
  - the caller has to cut the path out of the error message
  - a vcs error is shown and the user asks which file it means
what:
  Give a new error class of the vcs adapters the public readonly field
  `failedResource` with the full path, URL or executable that failed
triggers:
  - "extends InfraError {"
check: "failedResource"
tags: [error_handling, git]
paths:
  - "src/core/adapters/vcs/**"
---

# The resource in a vcs error

```ts
export class PackedRefsUnreadableError extends InfraError {
  readonly failedResource: string;

  constructor(refsPath: string, cause: Error) {
    super({ code: "INFRA_VCS_PACKED_REFS_UNREADABLE", message, hint, cause });
    this.failedResource = refsPath;
  }
}
```

- The value is complete: an absolute path, not a file name.
- The message may name it as well.
- Classes from before this rule get the field when they are changed.

## Why

The editor plugin opens the broken file for the user. It cut the path out of the
message, and each new wording broke it.

## Verify

Catch the error in the test and compare `failedResource` with the full path.
