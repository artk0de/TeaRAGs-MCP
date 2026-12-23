import type { WalkContext } from "../../../contracts/types/language.js";

/**
 * Innermost chunk containing `line` — smallest span, deeper scope on tie (the
 * rule `assignCallsToInnermostChunks` applies; a synthetic `Class#constructor`
 * duplicates its class's range, so equal spans are real). Linear scan: a
 * file's chunk list is small.
 */
export function innermostChunkSymbolId(line: number, chunks: WalkContext["chunks"]): string | undefined {
  let best: WalkContext["chunks"][number] | undefined;
  for (const chunk of chunks) {
    if (line < chunk.startLine || line > chunk.endLine) continue;
    if (best === undefined) {
      best = chunk;
      continue;
    }
    const span = chunk.endLine - chunk.startLine;
    const bestSpan = best.endLine - best.startLine;
    if (span < bestSpan || (span === bestSpan && chunk.scope.length > best.scope.length)) {
      best = chunk;
    }
  }
  return best?.symbolId;
}
