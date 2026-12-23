/**
 * Rust's exception to the shared env-read rule (`kernel/env-variable-reads.ts`,
 * bd tea-rags-mcp-rgogz). `Command::new("git").env("KEY", value)` and
 * `.env_remove("KEY")` configure a CHILD process. The one-argument
 * `Arg::new("key").env("KEY")` is clap reading the variable, so the argument
 * count is what tells the two builders apart.
 */

import type { EnvVariableAccess } from "../../kernel/index.js";

export function isChildProcessEnvironmentWrite({ form, segments, argumentCount }: EnvVariableAccess): boolean {
  if (form !== "call" || segments.length < 2) return false;
  const method = segments.at(-1);
  return method === "env_remove" || (method === "env" && argumentCount > 1);
}
