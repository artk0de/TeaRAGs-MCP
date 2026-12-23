import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Write `content` at `<root>/<path>`, creating the folders. */
export function writeFixture(root: string, path: string, content: string): void {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}
