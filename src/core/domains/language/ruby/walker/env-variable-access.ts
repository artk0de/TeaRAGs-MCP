/**
 * Ruby's exception to the shared env-read rule (`kernel/env-variable-reads.ts`,
 * bd tea-rags-mcp-rgogz). The process environment is the constant `ENV`. A
 * lowercase `env` that is indexed or messaged is a Rack environment
 * (`env['REQUEST_METHOD']`, `@env.fetch('HTTP_HOST')`) or `Rails.env`; only a
 * method NAMED `env` (`env('API_KEY')`) is a wrapper that reads a variable.
 */

import type { EnvVariableAccess } from "../../kernel/index.js";

export function isRackEnvironmentAccess({ form, segments }: EnvVariableAccess): boolean {
  const receivers = form === "call" ? segments.slice(0, -1) : segments;
  return receivers.some((segment) => /^@{0,2}env$/.test(segment));
}
