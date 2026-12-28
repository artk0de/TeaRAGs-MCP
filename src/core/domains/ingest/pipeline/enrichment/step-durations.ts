/**
 * Time one awaited step of an enrichment run into `stepDurationsMs`, the map
 * the run's metrics carry (bd tea-rags-mcp-pb435). A step that threw is recorded
 * too: it still consumed its time.
 *
 * The map belongs to ONE run — allocate a new one per run, never clear a shared
 * one: a second run may start before the first one settles.
 */
export async function timeEnrichmentStep<T>(
  stepDurationsMs: Record<string, number>,
  step: string,
  stepBody: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    return await stepBody();
  } finally {
    stepDurationsMs[step] = Date.now() - startedAt;
  }
}
