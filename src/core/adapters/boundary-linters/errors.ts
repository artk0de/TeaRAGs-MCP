/** Failures of a project's own linter, as opposed to what its rules say. */

import { InfraError } from "../errors.js";

/** The project's config does not load, and a generated file it may load is not what `sync` writes. */
export class ProjectEslintConfigError extends InfraError {
  constructor(root: string, relPath: string, cause: Error) {
    super({
      code: "INFRA_PROJECT_ESLINT_CONFIG_FAILED",
      message: `ESLint cannot load the config of ${root}, and ${relPath} differs from what \`tea-rags boundaries sync\` writes: ${cause.message}`,
      hint: "Run `tea-rags boundaries sync`, then retry; if the config still fails, fix the error it reports",
      cause,
    });
  }
}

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

/** The project's ESLint reads no flat config, so what it would answer is not what the project lints by. */
export class ProjectEslintUnsupportedError extends InfraError {
  constructor(root: string, foundVersion: string, minimalVersion: string) {
    super({
      code: "INFRA_PROJECT_ESLINT_UNSUPPORTED",
      message: `ESLint ${foundVersion} of ${root} is older than ${minimalVersion}, the first version TeaRAGs can ask about a flat config`,
      hint: `Upgrade the project's ESLint to ${minimalVersion} or later, then retry`,
    });
  }
}
