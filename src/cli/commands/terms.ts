/**
 * `tea-rags terms validate [path]` — checks a terms file by the readers' own
 * parser. Reads one file: no index, Qdrant, embedding server or config, so it
 * works on a draft outside any project.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Argv, CommandModule } from "yargs";

import {
  ProjectConfigDir,
  validateProjectTermsSource,
  type ProjectTermsValidationResult,
} from "../../core/api/index.js";
import { createColorizer } from "../infra/color.js";
import { findEnclosingGitRoot } from "../infra/git-root.js";

interface TermsValidateArgs {
  /** A terms file; the current project's `.tea-rags/terms.yml` when omitted. */
  path?: string;
  json?: boolean;
}

function projectTermsFile(): string {
  const cwd = process.cwd();
  return new ProjectConfigDir(findEnclosingGitRoot(cwd) ?? cwd).pathOf("terms");
}

function validateTermsFile(path: string): ProjectTermsValidationResult {
  const absolutePath = resolve(process.cwd(), path);
  if (!existsSync(absolutePath)) return { ok: false, field: "file", reason: "does not exist" };
  let source: string;
  try {
    source = readFileSync(absolutePath, "utf8");
  } catch (error) {
    return { ok: false, field: "file", reason: `cannot be read: ${(error as Error).message}` };
  }
  return validateProjectTermsSource(source, path);
}

function writeReport(path: string, result: ProjectTermsValidationResult): void {
  const c = createColorizer();
  if (!result.ok) {
    process.stdout.write(`${path}: ${c.alert(`${result.field}: ${result.reason}`)}\n`);
    return;
  }
  const counts = Object.entries(result.counts).map(([section, count]) => `${section}: ${count}`);
  process.stdout.write(`${c.ok("ok")} ${path}  ${c.dim(counts.join(", "))}\n`);
}

export function runTermsValidate(args: TermsValidateArgs): void {
  const path = args.path ?? projectTermsFile();
  const result = validateTermsFile(path);
  if (args.json) {
    const { ok, ...facts } = result;
    process.stdout.write(`${JSON.stringify({ valid: ok, path, ...facts }, null, 2)}\n`);
  } else {
    writeReport(path, result);
  }
  if (!result.ok) process.exitCode = 1;
}

export const termsCommand: CommandModule = {
  command: "terms",
  describe: "Check the project's declared vocabulary (.tea-rags/terms.yml)",
  builder: (yargs: Argv): Argv =>
    yargs
      .command(
        "validate [path]",
        "Validate a terms file (default: .tea-rags/terms.yml of the current project)",
        (y) =>
          y
            .positional("path", { type: "string", describe: "Terms file" })
            .option("json", { type: "boolean", describe: "Print the result as JSON" }),
        (argv) => {
          runTermsValidate(argv);
        },
      )
      .demandCommand(1, "Please specify a terms subcommand."),
  handler: () => {},
};
