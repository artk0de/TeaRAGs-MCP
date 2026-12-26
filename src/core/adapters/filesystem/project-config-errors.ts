/**
 * Project config directory errors (bd tea-rags-mcp-fl2q.1.1).
 */

import { ConfigError } from "../../primitives/errors/index.js";

/**
 * A file under `<root>/.tea-rags/` is unreadable as project config: invalid
 * YAML, a wrong shape, or a key the project config must not carry. Never
 * swallowed into `{}` — a broken committed config has to be loud.
 */
export class ProjectConfigError extends ConfigError {
  constructor(
    readonly file: string,
    detail: string,
    hint = `Fix ${file}: its \`env\` map takes registry env keys only (no secrets, no unknown keys), as block YAML.`,
  ) {
    super({ code: "CONFIG_VALUE_INVALID", message: `${file}: ${detail}`, hint });
  }
}

/** `terms.yml` breaks a rule of the vocabulary; `field` names the place, `reason` the rule. */
export class ProjectTermsError extends ProjectConfigError {
  constructor(
    file: string,
    readonly field: string,
    readonly reason: string,
  ) {
    super(file, `${field}: ${reason}`, `Fix ${file}, then run \`tea-rags terms validate\`.`);
  }
}
