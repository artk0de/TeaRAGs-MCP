/**
 * Git CLI adapter errors.
 */

import { InfraError } from "../../../errors.js";

export class GitCliNotFoundError extends InfraError {
  constructor() {
    super({
      code: "INFRA_GIT_CLI_NOT_FOUND",
      message: "Git CLI is not installed or not in PATH",
      hint: "Install git: https://git-scm.com/downloads",
      httpStatus: 503,
    });
  }
}

export class GitCliTimeoutError extends InfraError {
  constructor(command: string, timeoutMs: number, cause?: Error) {
    super({
      code: "INFRA_GIT_CLI_TIMEOUT",
      message: `Git command "${command}" timed out after ${timeoutMs}ms`,
      hint: "The repository may be too large, or git is unresponsive",
      httpStatus: 504,
      cause,
    });
  }
}

/**
 * `git grep` for `find_symbol(contains:)` failed for a reason other than "no
 * match" (exit 1): a missing root, a corrupt repository, a rejected pathspec.
 * Git's own stderr travels in `cause`.
 */
export class GitGrepFailedError extends InfraError {
  constructor(root: string, cause?: Error) {
    super({
      code: "INFRA_GIT_GREP_FAILED",
      message: `Literal search (git grep) failed in "${root}"`,
      hint: "Check that the path exists and is a readable directory; git's stderr is in the cause",
      httpStatus: 500,
      cause,
    });
  }
}
