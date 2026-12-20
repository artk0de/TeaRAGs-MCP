/**
 * The doc-target GC (bd tea-rags-mcp-bwilt.2, spec §4): target hash rows no
 * stamp cites and no stored edge reconstructs, then snapshots no stamp and no
 * retained hash points at. The retention rule is the store's
 * (`deleteUncitedDocTargets`, set-based); this module is the builder's one
 * call site, returning the counts its timing record carries.
 *
 * Run it only on a COMPLETE file map, after every write of the run: on a
 * partial map `DocTargetHashes` keeps keys it could not judge, and collecting
 * then would race the stamps the same run is about to write.
 */
import type {
  CodegraphDocReferenceStore,
  UncitedDocTargetDeletion,
} from "../../../../contracts/types/codegraph-storage.js";

/** Delete the uncited doc targets and unreferenced snapshots; the counts deleted. */
export async function collectUncitedDocTargets(
  graphDb: Pick<CodegraphDocReferenceStore, "deleteUncitedDocTargets">,
): Promise<UncitedDocTargetDeletion> {
  return graphDb.deleteUncitedDocTargets();
}
