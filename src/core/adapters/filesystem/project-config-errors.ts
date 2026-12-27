/**
 * Project config directory errors (bd tea-rags-mcp-fl2q.1.1).
 */

import { basename, dirname } from "node:path";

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
    hint = `Fix ${file}: ${expectedShapeOf(basename(file), basename(dirname(file)))}`,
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

/** What the file named `fileName` must hold; `config*.yml` is the default. */
function expectedShapeOf(fileName: string, dirName: string): string {
  if (dirName === "boundaries") {
    return "a boundaries/<domain>.yml takes `version: 1`, a `root` directory, a `layers` map and optional `exceptions`, all under that root.";
  }
  if (fileName === "boundaries") {
    return "`boundaries` is the directory of per-domain files <domain>.yml.";
  }
  if (fileName.startsWith("boundaries")) {
    return "boundaries.yml takes `version: 1`, a `layers` map and optional `exceptions`, and has no local override.";
  }
  if (fileName.startsWith("collections")) {
    return "it holds a `collections` map of name → declaration; an `env` map there takes registry env keys only.";
  }
  return "its `env` map takes registry env keys only (no secrets, no unknown keys), as block YAML.";
}
