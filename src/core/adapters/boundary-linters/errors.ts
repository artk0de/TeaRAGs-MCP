/** Failures of a project's own linter, as opposed to what its rules say. */

import { InfraError } from "../errors.js";

/** The project configures ESLint, but `eslint` does not resolve from its root. */
export class ProjectEslintMissingError extends InfraError {
  constructor(root: string, cause?: Error) {
    super({
      code: "INFRA_PROJECT_ESLINT_MISSING",
      message: `ESLint is not installed in ${root}`,
      hint: "Install the project's dependencies (its own ESLint is used, never the one of TeaRAGs), then retry",
      cause,
    });
  }
}
