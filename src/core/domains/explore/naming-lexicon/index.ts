export {
  detectIdentifierCasing,
  joinIdentifierWords,
  pluralizeIdentifierWord,
  pluralizeIdentifierWords,
  renderIdentifier,
  renderIdentifierPlural,
  singularizeIdentifierWord,
  splitIdentifierWords,
  stripIdentifierDecorations,
  typeNameLastSegment,
  typeNameWords,
} from "./casing.js";
export {
  CONCEPT_WITHOUT_DECLARED_TERM_NOTICE,
  declaredTermsInConcept,
  declaredTermsInTypeNames,
  withDeclaredAlternatives,
} from "./declared-terms.js";
export { judgeGenericNames } from "./generic-names.js";
export type { GenericNameThresholds, JudgedGenericName } from "./generic-names.js";
export { isTypeFamilyRoleName, mergeUnqualifiedTypeSpellings } from "./homonyms.js";
export type { HomonymTypeCount, HomonymTypeShape } from "./homonyms.js";
export {
  deriveMethodVerbLexicon,
  groupMethodsByTail,
  judgeUntypedMethodName,
  methodLastWordPattern,
  methodNounTail,
  methodVerbOf,
} from "./method-vocabulary.js";
export { buildMethodVerbGroups, methodVerbLexiconHeads, methodVerbLexicons } from "./method-verb-groups.js";
export type { MethodVerbGroup, MethodVerbGroupOptions, MethodVerbNamespace } from "./method-verb-groups.js";
export type { UntypedMethodEvidence, UntypedMethodVerdict } from "./method-vocabulary.js";
export { CONNECTOR_WORDS, splitNameSlots, typeNameParts } from "./name-slots.js";
export type { NameSlots, TypeNameParser, TypeNameParts } from "./name-slots.js";
export {
  NAMING_VERB_PREFIXES,
  calleeDerivedName,
  calleeDerivedWords,
  classifyNamingShape,
  isNonConceptType,
  isWeakerNamingShape,
  matchesTypeWords,
  mergedHolders,
  mergedSameTypeSiblingN,
  shapeDistribution,
  spellsTypeName,
} from "./shapes.js";
export type { NamingShapeContext, NamingShapeDistribution, NamingShapeInput, NamingShapeRow } from "./shapes.js";
export {
  alignHead,
  alignQualifiers,
  anchoredHeadCandidates,
  correctedSimilarityFloor,
  establishedModifiers,
  MIN_NULL_SAMPLE_HEADS,
  modifierLift,
  NULL_SAMPLE_HEADS,
  NULL_SIMILARITY_QUANTILE,
  nullHeadSample,
  nullSimilarityDistribution,
  pathTerms,
  perComparisonQuantile,
  sharesWordStem,
  similarityQuantile,
} from "./term-alignment.js";
export type { HeadCandidate, ModifierUse, PathTerm } from "./term-alignment.js";
export { extractConceptTerms } from "./terms.js";
export type { ConceptTermHolder } from "./terms.js";
export { typeNameHeadCarriers } from "./type-name-heads.js";

export {
  MIN_ROLE_MEMBERS,
  TYPE_ROLE_THRESHOLDS,
  deriveTypeRoles,
  expectedRoleFor,
  filePrimaryDeclaration,
} from "./type-roles.js";
export type { TypeNameRow, TypeRoleAssignment, TypeRoleThresholds } from "./type-roles.js";
export {
  buildDependencyNormFilePrimaryTypes,
  buildDependencyNormFileRoles,
  buildDependencyNormFileSuperclassFiles,
} from "./file-roles.js";
export {
  TYPE_DRAFT_KINDS,
  judgeDraftName,
  judgeTypeDraft,
  reexportTwins,
  singleCarrierHeadFiles,
  typeDraftAlignmentWords,
  typeDraftEvidence,
  typeDraftMeaningPairs,
  typeDraftPopulation,
  typeFamilyMembers,
  typeNameEvidence,
  withFamilyAnalogues,
} from "./verdicts.js";
export type {
  DraftNameJudgementInput,
  FileLocalBindings,
  FileLocalRoleBinding,
  ReexportTwins,
  TypeDraftJudgementInput,
  TypeDraftPopulation,
  TypeNameEvidence,
  NamingByCalleeRow,
  NamingByTypeRow,
  NamingReturnVerbShare,
} from "./verdicts.js";
export type {
  ConceptTerm,
  NamingBorderline,
  NamingExpectedTypeRole,
  NamingPreference,
  NamingShape,
  NamingShapeShare,
  NamingVerdict,
  TermAlternative,
  TypeNameHeadCarriers,
  TypeRoleEvidence,
} from "../../../contracts/types/naming-lexicon.js";
