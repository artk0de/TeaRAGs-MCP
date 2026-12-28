import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { installCliFailHandler } from "./cli-error-output.js";
import { autoUpdateCommand } from "./commands/auto-update.js";
import { boundariesCommand } from "./commands/boundaries.js";
import { callCommand } from "./commands/call.js";
import { collectionsCommand } from "./commands/collections.js";
import { doctorCommand } from "./commands/doctor.js";
import { indexCodebaseCommand } from "./commands/index-codebase.js";
import { initCommand } from "./commands/init.js";
import { llamaServerCommand } from "./commands/llama-server.js";
import { primeCommand } from "./commands/prime.js";
import { projectCommand } from "./commands/project.js";
import { projectsCommand } from "./commands/projects.js";
import { qdrantCommand } from "./commands/qdrant.js";
import { recipesCommand } from "./commands/recipes.js";
import { resolveCodegraphResidualCommand } from "./commands/resolve-codegraph-residual.js";
import { resourceCommand } from "./commands/resource.js";
import { rustcDriverCommand } from "./commands/rustc-driver.js";
import { serverCommand } from "./commands/server.js";
import { termsCommand } from "./commands/terms.js";
import { tuneCommand } from "./commands/tune.js";
import { updateCommand } from "./commands/update.js";
import { worktreeCommand } from "./commands/worktree.js";
import { maybeCompleteProjectName } from "./completion.js";
import { PackageJsonVersionSource } from "./update-check/version-source.js";

/**
 * This package's version, for `--version`. Left to guess, yargs reads the
 * package.json above its own `node_modules` — in an npm install the
 * consumer's. An unreadable version must not take every other command down, so
 * the reason becomes the answer of `--version` instead.
 */
function resolveCliVersion(): string {
  try {
    return new PackageJsonVersionSource().getCurrent();
  } catch (error) {
    return `unknown (${error instanceof Error ? error.message : String(error)})`;
  }
}

/**
 * Create a yargs CLI instance.
 * @param argv - Command line arguments. Pass `undefined` to use process.argv.
 */
export function createCli(argv?: string[]): ReturnType<typeof yargs> {
  const argvSource = argv ?? hideBin(process.argv);
  return installCliFailHandler(yargs(argvSource))
    .scriptName("tea-rags")
    .version(resolveCliVersion())
    .command(serverCommand)
    .command(callCommand)
    .command(resourceCommand)
    .command(tuneCommand)
    .command(primeCommand)
    .command(updateCommand)
    .command(projectCommand)
    .command(projectsCommand)
    .command(collectionsCommand)
    .command(recipesCommand)
    .command(termsCommand)
    .command(initCommand)
    .command(boundariesCommand)
    .command(worktreeCommand)
    .command(doctorCommand)
    .command(qdrantCommand)
    .command(indexCodebaseCommand)
    .command(resolveCodegraphResidualCommand)
    .command(llamaServerCommand)
    .command(rustcDriverCommand)
    .command(autoUpdateCommand)
    .completion(
      "completion",
      "Print the shell completion script (bash/zsh). Eval its output in your rc file.",
      // yargs treats this as a "fallback completion function" only when
      // fn.length > 3 (see yargs/lib/completion.js isFallbackCompletionFunction).
      // With 4 params yargs ignores the return value entirely — results MUST
      // be emitted via either `defaultCompletions()` (yargs builds defaults)
      // or `done(matches)` (our custom list).
      (
        _current: string,
        parsedArgv: { _?: unknown[] } | undefined,
        defaultCompletions: () => void,
        done: (completions: string[]) => void,
      ) => {
        const rawPositionals: unknown[] = parsedArgv?._ ?? [];
        const positionals = rawPositionals.map((v) => String(v));
        const tokens = argvSource;
        const projectMatches = maybeCompleteProjectName(tokens, positionals);
        if (projectMatches !== null) {
          done(projectMatches);
          return;
        }
        // Let yargs emit its built-in completions (subcommands, flags) for any
        // position we don't intercept.
        defaultCompletions();
      },
    )
    .demandCommand(1, "Please specify a command. Run with --help to see available commands.")
    .strict()
    .help();
}
