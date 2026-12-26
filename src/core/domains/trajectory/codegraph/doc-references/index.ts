export { DOC_ARCHIVE_GLOBS, isArchiveDoc } from "./archive.js";
export { extractEnvVariableMentions, isChangelogDoc } from "./env-variable-mentions.js";
export { EnvVariableInventory, judgeEnvVariableNames, type EnvVariableVerdict } from "./env-variable-inventory.js";
export { envSampleNamesOf } from "./env-sample-names.js";
export { isPlatformEnvName } from "./platform-env-names.js";
export {
  countUndocumentedEnvVariables,
  readEnvVariableInventoryStatus,
  readUndocumentedEnvVariables,
  undocumentedEnvVariablesIn,
  type UndocumentedEnvVariable,
  type UndocumentedEnvVariableList,
  type UndocumentedEnvVariableRead,
  type UndocumentedEnvVariableReport,
} from "./undocumented-env-variables.js";
export { declaresMember, definitionBodyText, mentionedMember } from "./member-declaration.js";
export { everTrackedPaths, isBrokenPathMention } from "./path-mention.js";
export { DocResolutionKeyRecorder, resolutionKeyDigest } from "./resolution-keys.js";
export {
  acceptDocReference,
  docLocalityRoot,
  type DocReferenceContext,
  type DocReferenceGateInput,
  type DocReferenceVerdict,
} from "./acceptance.js";
export {
  extractLinkMentions,
  extractSymbolMentions,
  FILE_NAME_EXTENSIONS,
  stripBreadcrumb,
  type LinkMention,
  type LinkMentionForm,
  type SymbolMention,
  type SymbolMentionContext,
  type SymbolMentionShape,
} from "./mention-extraction.js";
export {
  createDocReferenceResolver,
  createRepoFileSet,
  linkTargetExists,
  resolveFileNameMention,
  resolveLinkTarget,
  SymbolMentionIndex,
  type DocReferenceResolver,
  type DocReferenceResolverInput,
  type DocSymbolEntry,
  type LinkResolution,
  type LinkTargetKind,
  type LinkTargetMatch,
  type RepoFileSet,
  type SymbolMentionResolution,
} from "./mention-resolution.js";
export {
  DOC_REFERENCE_REVISION,
  extractSectionReferences,
  type DocSectionReferenceEdge,
  type DocSectionReferences,
} from "./section-references.js";
export { isSubtreeMember } from "./declared-references.js";
export { docSectionOrdinals, docSectionTargets, stampDocSections, type DocSectionTargets } from "./section-stamps.js";
export { directoryMembershipHash } from "./directory-membership.js";
export { coveringSymbolsOf, parseLineAnchor, type DocLineRange } from "./line-anchor.js";
export {
  isMemberSurfaceKind,
  memberHeader,
  MemberSurfaceIndex,
  memberSurfaceHash,
  type MemberSurfaceInput,
} from "./member-surface.js";
export {
  DocHistoricalBaseline,
  type DocHistoryBaselineStatus,
  type FirstStampCandidate,
} from "./historical-baseline.js";
export {
  decodeHistoricalStamp,
  encodeHistoricalStamp,
  historicalFirstStamp,
  type HistoricalStamp,
} from "./historical-stamp.js";
export { DocSectionStamper, type DocStampInput } from "./section-stamper.js";
export {
  DocTargetHashes,
  isDocDriftFileTarget,
  symbolBodyHash,
  type DocTargetHashesInput,
  type DocTargetHashWrite,
} from "./target-body-hash.js";
export { decodeDocTargetKey, encodeDocTargetKey, type DocDriftPathTarget, type DocDriftTarget } from "./target-key.js";
export { diffDocTargetSnapshots } from "./snapshot-diff.js";
export {
  treeDocTargetHashes,
  treeDocTargetHashesWithSnapshots,
  type TreeDocTargetHashes,
  type DocTargetTreeDelta,
  type TreeDocTargetHash,
  type TreeDocTargetHashesInput,
} from "./tree-target-hashes.js";
export {
  createDocReferenceHooks,
  DocReferenceBuilder,
  type DocReferenceBuilderDeps,
  type DocReferenceBuildOutcome,
} from "./builder.js";
