import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";

/**
 * Write `content` to `path` through a temp file beside it, renamed into place:
 * another process reading `path` gets the previous file or the new one, never
 * a part of either. A failed write removes its temp file and throws.
 *
 * An existing target is treated as a write in place would treat it: a symlink
 * is written through, its permissions stay, and a read-only file is refused —
 * the rename alone needs only a writable directory.
 */
export function writeFileAtomicSync(path: string, content: string | Buffer): void {
  const existing = statSync(path, { throwIfNoEntry: false });
  if (existing) accessSync(path, constants.W_OK);
  const target = existing ? realpathSync(path) : path;
  const temp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, content);
    if (existing) chmodSync(temp, existing.mode);
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
