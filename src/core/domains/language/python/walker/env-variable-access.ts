/**
 * Python's exception to the shared env-read rule (`kernel/env-variable-reads.ts`,
 * bd tea-rags-mcp-rgogz). A WSGI application receives its request as a mapping
 * also called `environ`, and nothing in the syntax tells it from
 * `from os import environ`. The gateway keys do: they are fixed by PEP 3333 and
 * CGI. `os.environ` is never a request, whatever the key.
 */

import type { EnvVariableAccess } from "../../kernel/index.js";

/** `HTTP_PROXY` is left out: it is the one `HTTP_*` name processes really read. */
const GATEWAY_KEY =
  /^(?:HTTP_(?!PROXY$)\w+|REQUEST_(?:METHOD|URI)|REMOTE_(?:ADDR|HOST|PORT|USER)|SERVER_(?:NAME|PORT|PROTOCOL|SOFTWARE)|CONTENT_(?:TYPE|LENGTH)|PATH_INFO|QUERY_STRING|SCRIPT_NAME|GATEWAY_INTERFACE)$/;

export function isWsgiEnvironmentAccess({ name, segments }: EnvVariableAccess): boolean {
  const at = segments.indexOf("environ");
  return at !== -1 && segments[at - 1] !== "os" && GATEWAY_KEY.test(name);
}
