/**
 * The files TeaRAGs draws layers from. A project's ESLint may lint others too;
 * which those are, only its config says.
 */
export const SCRIPT_EXTENSIONS: readonly string[] = [
  "js",
  "jsx",
  "mjs",
  "mjsx",
  "cjs",
  "cjsx",
  "ts",
  "tsx",
  "mts",
  "mtsx",
  "cts",
  "ctsx",
];
const SCRIPT_FILE = new RegExp(`\\.(?:${SCRIPT_EXTENSIONS.join("|")})$`);

export function isScriptFile(relPath: string): boolean {
  return SCRIPT_FILE.test(relPath);
}
