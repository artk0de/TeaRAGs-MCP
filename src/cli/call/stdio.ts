/** Stdout hygiene for one-shot CLI commands that run the MCP server in-process. */

/**
 * Keep stdout for the tool's answer alone: anything the in-process server
 * logs through `console.log/info/debug` goes to stderr for the duration — the
 * same contract the stdio transport already imposes on the server.
 */
export function routeConsoleToStderr(): () => void {
  const saved = { log: console.log, info: console.info, debug: console.debug };
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  return () => {
    console.log = saved.log;
    console.info = saved.info;
    console.debug = saved.debug;
  };
}

/** Resolves once everything written to `stream` so far has been flushed. */
export async function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    stream.write("", () => {
      resolve();
    });
  });
}

/**
 * Keep stdout for the answer of a command that runs a project's own code: what
 * that code writes to `process.stdout` goes to stderr until `restore`, and only
 * `write` reaches stdout.
 */
export function reserveStdout(): { write: (text: string) => void; restore: () => void } {
  const original = Reflect.get(process.stdout, "write");
  process.stdout.write = process.stderr.write.bind(process.stderr);
  return {
    write: (text) => {
      original.call(process.stdout, text);
    },
    restore: () => {
      process.stdout.write = original;
    },
  };
}
