import type { Argv } from "yargs";

import { TeaRagsError } from "../core/api/public/index.js";

/** `DEBUG` set to anything but empty/`0`/`false` — the CLI-wide debug convention. */
function isDebugEnv(): boolean {
  const raw = process.env.DEBUG;
  return raw !== undefined && raw !== "" && raw !== "0" && raw.toLowerCase() !== "false";
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return cause.stack ?? `${cause.name}: ${cause.message}`;
  return String(cause);
}

/**
 * Render a command-handler failure for stderr. Typed errors print their code,
 * message and hint only; any other error prints its message. DEBUG appends the
 * stack and the whole cause chain.
 */
export function formatCliError(err: unknown, debug: boolean = isDebugEnv()): string {
  const lines: string[] = [];
  if (err instanceof TeaRagsError) {
    lines.push(`Error [${err.code}]: ${err.message}`);
    if (err.hint) lines.push(`Hint: ${err.hint}`);
  } else if (err instanceof Error) {
    lines.push(`Error: ${err.message}`);
  } else {
    lines.push(`Error: ${String(err)}`);
  }
  if (debug) {
    if (err instanceof Error && err.stack) lines.push(err.stack);
    const seen = new Set<unknown>([err]);
    let cause: unknown = err instanceof Error ? err.cause : undefined;
    while (cause !== undefined && !seen.has(cause)) {
      seen.add(cause);
      lines.push(`Caused by: ${describeCause(cause)}`);
      cause = cause instanceof Error ? cause.cause : undefined;
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * yargs reports an async handler rejection through `.fail` and then still
 * rejects `parseAsync` with the same error, so `main().catch` sees it again.
 */
const reportedErrors = new WeakSet<object>();

/** Print a handler failure to stderr (once per error object) and mark the process as failed. */
export function reportCliError(err: unknown): void {
  process.exitCode = 1;
  if (typeof err === "object" && err !== null) {
    if (reportedErrors.has(err)) return;
    reportedErrors.add(err);
  }
  process.stderr.write(formatCliError(err));
}

/**
 * yargs `.fail` contract: `err` set = a command handler rejected (print the
 * error only); `err` unset = validation failure (usage + message, as yargs does
 * by default).
 */
export function installCliFailHandler<T>(cli: Argv<T>): Argv<T> {
  return cli.fail((msg: string | null, err: Error | undefined) => {
    if (err) {
      reportCliError(err);
      return;
    }
    cli.showHelp("error");
    console.error();
    if (msg) console.error(msg);
    cli.exit(1, new Error(msg ?? "validation failed"));
  });
}
