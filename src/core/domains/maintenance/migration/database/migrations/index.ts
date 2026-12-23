/**
 * Migration registry — ordered list of SQL and procedural migrations applied
 * by the generic `runMigrations` runner. Add new migrations at the bottom with
 * the next numeric prefix.
 */
import type { DatabaseMigration } from "../runner.js";
import { SQL_001_CG_SYMBOLS_INIT } from "./001-cg-symbols-init.js";
import { SQL_002_CG_SYMBOLS_TABLE } from "./002-cg-symbols-table.js";
import { SQL_003_CG_SYMBOLS_CYCLES } from "./003-cg-symbols-cycles.js";
import { SQL_004_CG_SYMBOLS_METRICS } from "./004-cg-symbols-metrics.js";
import { SQL_005_CG_SYMBOLS_INHERITANCE } from "./005-cg-symbols-inheritance.js";
import { SQL_006_CG_EDGE_KIND } from "./006-cg-edge-kind.js";
import { SQL_007_CG_SYMBOLS_CHUNK_ID } from "./007-cg-symbols-chunk-id.js";
import { SQL_008_CG_RUN_STATS_EXTERNAL } from "./008-cg-run-stats-external.js";
import { SQL_009_CG_RUN_STATS_LANGUAGE } from "./009-cg-run-stats-language.js";
import { SQL_010_CG_RUN_STATS_UNRESOLVABLE } from "./010-cg-run-stats-unresolvable.js";
import { SQL_011_CG_RUN_STATS_NO_IN_PROJECT_DEF } from "./011-cg-run-stats-no-in-project-def.js";
import { SQL_012_CG_SYMBOLS_ARITY_VISIBILITY } from "./012-cg-symbols-arity-visibility.js";
import { SQL_013_CG_AMBIGUOUS_FANOUT } from "./013-cg-ambiguous-fanout.js";
import { SQL_014_CG_METHOD_EDGES_SOURCE_PATH_INDEX } from "./014-cg-method-edges-source-path-index.js";
import { SQL_015_CG_RUN_STATS_CORE_AMBIGUOUS } from "./015-cg-run-stats-core-ambiguous.js";
import { SQL_016_CG_SYMBOLS_ABSTRACT_STUB } from "./016-cg-symbols-abstract-stub.js";
import { SQL_017_CG_SYMBOLS_FILES_CONTENT_HASH } from "./017-cg-symbols-files-content-hash.js";
import { SQL_018_CG_CYCLES_DROP_SECONDARY_INDEXES } from "./018-cg-cycles-drop-secondary-indexes.js";
import { SQL_019_CG_DROP_UNEARNED_SECONDARY_INDEXES } from "./019-cg-drop-unearned-secondary-indexes.js";
import { SQL_020_CG_METHOD_EDGES_SOURCE_PATH_PK } from "./020-cg-method-edges-source-path-pk.js";
import { SQL_021_CG_PASS1_AGGREGATES } from "./021-cg-pass1-aggregates.js";
import { SQL_022_CG_RUN_STATS_UNNARROWED_TEMPLATE } from "./022-cg-run-stats-unnarrowed-template.js";
import { SQL_023_CG_SIGNALS_PREV } from "./023-cg-signals-prev.js";
import { SQL_024_CG_SYMBOLS_LINE_RANGE } from "./024-cg-symbols-line-range.js";
import { SQL_025_CG_FILE_RESOLVE_STATS } from "./025-cg-file-resolve-stats.js";
import { SQL_026_CG_METHOD_EDGES_NULLABLE_TARGET } from "./026-cg-method-edges-nullable-target.js";
import { SQL_027_CG_AMBIGUOUS_FANOUT_SOURCE_PATH_PK } from "./027-cg-ambiguous-fanout-source-path-pk.js";
import { SQL_028_CG_DERIVED_FILE_SCOPED_KEY } from "./028-cg-derived-file-scoped-key.js";
import { SQL_029_CG_DERIVED_STALE } from "./029-cg-derived-stale.js";
import { SQL_030_CG_FILE_EDGE_EXPORT_NAMES } from "./030-cg-file-edge-export-names.js";
import { SQL_031_CG_TEMPORAL_INIT } from "./031-cg-temporal-init.js";
import { SQL_032_CG_SYMBOLS_FILES_TYPE_ABSTRACTNESS } from "./032-cg-symbols-files-type-abstractness.js";
import { SQL_033_CG_IDENTIFIERS } from "./033-cg-identifiers.js";
import { SQL_034_CG_IDENTIFIERS_TYPE_MULTIPLICITY } from "./034-cg-identifiers-type-multiplicity.js";
import { SQL_035_CG_SYMBOLS_SYMBOL_KIND } from "./035-cg-symbols-symbol-kind.js";
import { SQL_036_CG_IDENTIFIERS_CALL_UNWRAP } from "./036-cg-identifiers-call-unwrap.js";
import { SQL_037_CG_TYPE_ONLY_FILE_EDGES } from "./037-cg-type-only-file-edges.js";
import { SQL_038_CG_TYPE_DECLARATIONS } from "./038-cg-type-declarations.js";
import { SQL_039_CG_HIERARCHY_DEPENDENCIES } from "./039-cg-hierarchy-dependencies.js";
import { SQL_040_CG_TYPE_DECLARATIONS_MEMBER_COUNTS } from "./040-cg-type-declarations-member-counts.js";
import { SQL_041_CG_TEMPORAL_SYMBOL_COMMITS } from "./041-cg-temporal-symbol-commits.js";
import { SQL_042_CG_TEMPORAL_BUNDLE_FILES } from "./042-cg-temporal-bundle-files.js";
import { SQL_043_CG_TEMPORAL_BUNDLE_COMMITS } from "./043-cg-temporal-bundle-commits.js";
import { SQL_044_CG_TEMPORAL_BURSTS } from "./044-cg-temporal-bursts.js";
import { SQL_045_CG_TEMPORAL_BUNDLE_TASK_IDS } from "./045-cg-temporal-bundle-task-ids.js";
import { SQL_046_CG_TEMPORAL_BUNDLE_FILE_LINES } from "./046-cg-temporal-bundle-file-lines.js";
import { SQL_047_CG_TEMPORAL_BUNDLE_COMMITTED_AT } from "./047-cg-temporal-bundle-committed-at.js";
import { dropLegacyReviewEdgeTables } from "./048-cg-drop-legacy-review-edge-tables.js";
import { SQL_049_CG_SYMBOLS_EDGES_FIELD } from "./049-cg-symbols-edges-field.js";
import { SQL_050_CG_TYPE_DECLARATIONS_ASYNC_METHOD_COUNT } from "./050-cg-type-declarations-async-method-count.js";
import { SQL_051_CG_FILE_EDGE_REEXPORT_BINDINGS } from "./051-cg-file-edge-reexport-bindings.js";
import { SQL_052_CG_TEMPORAL_BUNDLE_RENAME_SWEEP } from "./052-cg-temporal-bundle-rename-sweep.js";
import { SQL_053_CG_RESIDUAL_CALL_SITES } from "./053-cg-residual-call-sites.js";
import { SQL_054_CG_METHOD_EDGES_ORIGIN } from "./054-cg-method-edges-origin.js";
import { SQL_055_CG_RESIDUAL_CALL_SITES_RECEIVER } from "./055-cg-residual-call-sites-receiver.js";
import { SQL_056_CG_FILE_EDGES_ORIGIN } from "./056-cg-file-edges-origin.js";
import { SQL_057_CG_RUN_STATS_NARROWED } from "./057-cg-run-stats-narrowed.js";
import { SQL_058_CG_RESIDUAL_EXTERNAL_SITES } from "./058-cg-residual-external-sites.js";
import { SQL_059_CG_RESIDUAL_CALL_SITES_REASON } from "./059-cg-residual-call-sites-reason.js";
import { SQL_060_CG_CALLER_PARAM_OBSERVATIONS } from "./060-cg-caller-param-observations.js";
import { SQL_061_CG_RESIDUAL_RECEIVER_GROUPS } from "./061-cg-residual-receiver-groups.js";
import { SQL_062_CG_RESIDUAL_DOWNSTREAM_GROUP } from "./062-cg-residual-downstream-group.js";
import { SQL_063_CG_RESIDUAL_CLASS_SETS } from "./063-cg-residual-class-sets.js";
import { SQL_064_CG_RESIDUAL_SCHEMA_ATTRIBUTES } from "./064-cg-residual-schema-attributes.js";
import { SQL_065_CG_RESIDUAL_CALIBRATION } from "./065-cg-residual-calibration.js";
import { SQL_066_CG_RUSTC_DRIVER_STATUS } from "./066-cg-rustc-driver-status.js";
import { SQL_067_CG_DROP_EDGE_FILE_TARGET_INDEX } from "./067-cg-drop-edge-file-target-index.js";
import { SQL_068_CG_CREATE_EDGE_FILE_TARGET_INDEX } from "./068-cg-create-edge-file-target-index.js";
import { STORAGE_FORMAT_2_MIGRATION } from "./069-cg-storage-format-2.js";
import { SQL_070_CG_DOC_REFERENCES } from "./070-cg-doc-references.js";
import { SQL_071_CG_DOC_RESOLUTION_KEYS } from "./071-cg-doc-resolution-keys.js";
import { SQL_072_CG_DOC_DRIFT_STAMPS } from "./072-cg-doc-drift-stamps.js";
import { SQL_073_CG_DOC_STAMPS_HISTORICAL_RESET } from "./073-cg-doc-stamps-historical-reset.js";
import { SQL_074_CG_DROP_LEGACY_DOC_INDEXES } from "./074-cg-drop-legacy-doc-indexes.js";
import { SQL_075_CG_DOC_TARGET_SNAPSHOTS } from "./075-cg-doc-target-snapshots.js";
import { SQL_076_CG_ENV_VARIABLES } from "./076-cg-env-variables.js";

export type { DatabaseMigration } from "../runner.js";

export const DATABASE_MIGRATIONS: DatabaseMigration[] = [
  { filename: "001-cg-symbols-init.sql", sql: SQL_001_CG_SYMBOLS_INIT },
  { filename: "002-cg-symbols-table.sql", sql: SQL_002_CG_SYMBOLS_TABLE },
  { filename: "003-cg-symbols-cycles.sql", sql: SQL_003_CG_SYMBOLS_CYCLES },
  { filename: "004-cg-symbols-metrics.sql", sql: SQL_004_CG_SYMBOLS_METRICS },
  { filename: "005-cg-symbols-inheritance.sql", sql: SQL_005_CG_SYMBOLS_INHERITANCE },
  { filename: "006-cg-edge-kind.sql", sql: SQL_006_CG_EDGE_KIND },
  { filename: "007-cg-symbols-chunk-id.sql", sql: SQL_007_CG_SYMBOLS_CHUNK_ID },
  { filename: "008-cg-run-stats-external.sql", sql: SQL_008_CG_RUN_STATS_EXTERNAL },
  { filename: "009-cg-run-stats-language.sql", sql: SQL_009_CG_RUN_STATS_LANGUAGE },
  { filename: "010-cg-run-stats-unresolvable.sql", sql: SQL_010_CG_RUN_STATS_UNRESOLVABLE },
  { filename: "011-cg-run-stats-no-in-project-def.sql", sql: SQL_011_CG_RUN_STATS_NO_IN_PROJECT_DEF },
  { filename: "012-cg-symbols-arity-visibility.sql", sql: SQL_012_CG_SYMBOLS_ARITY_VISIBILITY },
  { filename: "013-cg-ambiguous-fanout.sql", sql: SQL_013_CG_AMBIGUOUS_FANOUT },
  { filename: "014-cg-method-edges-source-path-index.sql", sql: SQL_014_CG_METHOD_EDGES_SOURCE_PATH_INDEX },
  { filename: "015-cg-run-stats-core-ambiguous.sql", sql: SQL_015_CG_RUN_STATS_CORE_AMBIGUOUS },
  { filename: "016-cg-symbols-abstract-stub.sql", sql: SQL_016_CG_SYMBOLS_ABSTRACT_STUB },
  { filename: "017-cg-symbols-files-content-hash.sql", sql: SQL_017_CG_SYMBOLS_FILES_CONTENT_HASH },
  { filename: "018-cg-cycles-drop-secondary-indexes.sql", sql: SQL_018_CG_CYCLES_DROP_SECONDARY_INDEXES },
  { filename: "019-cg-drop-unearned-secondary-indexes.sql", sql: SQL_019_CG_DROP_UNEARNED_SECONDARY_INDEXES },
  { filename: "020-cg-method-edges-source-path-pk.sql", sql: SQL_020_CG_METHOD_EDGES_SOURCE_PATH_PK },
  { filename: "021-cg-pass1-aggregates.sql", sql: SQL_021_CG_PASS1_AGGREGATES },
  { filename: "022-cg-run-stats-unnarrowed-template.sql", sql: SQL_022_CG_RUN_STATS_UNNARROWED_TEMPLATE },
  { filename: "023-cg-signals-prev.sql", sql: SQL_023_CG_SIGNALS_PREV },
  { filename: "024-cg-symbols-line-range.sql", sql: SQL_024_CG_SYMBOLS_LINE_RANGE },
  { filename: "025-cg-file-resolve-stats.sql", sql: SQL_025_CG_FILE_RESOLVE_STATS },
  { filename: "026-cg-method-edges-nullable-target.sql", sql: SQL_026_CG_METHOD_EDGES_NULLABLE_TARGET },
  { filename: "027-cg-ambiguous-fanout-source-path-pk.sql", sql: SQL_027_CG_AMBIGUOUS_FANOUT_SOURCE_PATH_PK },
  { filename: "028-cg-derived-file-scoped-key.sql", sql: SQL_028_CG_DERIVED_FILE_SCOPED_KEY },
  { filename: "029-cg-derived-stale.sql", sql: SQL_029_CG_DERIVED_STALE },
  { filename: "030-cg-file-edge-export-names.sql", sql: SQL_030_CG_FILE_EDGE_EXPORT_NAMES },
  { filename: "031-cg-temporal-init.sql", sql: SQL_031_CG_TEMPORAL_INIT },
  { filename: "032-cg-symbols-files-type-abstractness.sql", sql: SQL_032_CG_SYMBOLS_FILES_TYPE_ABSTRACTNESS },
  { filename: "033-cg-identifiers.sql", sql: SQL_033_CG_IDENTIFIERS },
  { filename: "034-cg-identifiers-type-multiplicity.sql", sql: SQL_034_CG_IDENTIFIERS_TYPE_MULTIPLICITY },
  { filename: "035-cg-symbols-symbol-kind.sql", sql: SQL_035_CG_SYMBOLS_SYMBOL_KIND },
  { filename: "036-cg-identifiers-call-unwrap.sql", sql: SQL_036_CG_IDENTIFIERS_CALL_UNWRAP },
  { filename: "037-cg-type-only-file-edges.sql", sql: SQL_037_CG_TYPE_ONLY_FILE_EDGES },
  { filename: "038-cg-type-declarations.sql", sql: SQL_038_CG_TYPE_DECLARATIONS },
  { filename: "039-cg-hierarchy-dependencies.sql", sql: SQL_039_CG_HIERARCHY_DEPENDENCIES },
  { filename: "040-cg-type-declarations-member-counts.sql", sql: SQL_040_CG_TYPE_DECLARATIONS_MEMBER_COUNTS },
  { filename: "041-cg-temporal-symbol-commits.sql", sql: SQL_041_CG_TEMPORAL_SYMBOL_COMMITS },
  { filename: "042-cg-temporal-bundle-files.sql", sql: SQL_042_CG_TEMPORAL_BUNDLE_FILES },
  { filename: "043-cg-temporal-bundle-commits.sql", sql: SQL_043_CG_TEMPORAL_BUNDLE_COMMITS },
  { filename: "044-cg-temporal-bursts.sql", sql: SQL_044_CG_TEMPORAL_BURSTS },
  { filename: "045-cg-temporal-bundle-task-ids.sql", sql: SQL_045_CG_TEMPORAL_BUNDLE_TASK_IDS },
  { filename: "046-cg-temporal-bundle-file-lines.sql", sql: SQL_046_CG_TEMPORAL_BUNDLE_FILE_LINES },
  { filename: "047-cg-temporal-bundle-committed-at.sql", sql: SQL_047_CG_TEMPORAL_BUNDLE_COMMITTED_AT },
  // Procedural (no `.sql` twin): the ledger key ends in `.ts` because the module IS the migration.
  { filename: "048-cg-drop-legacy-review-edge-tables.ts", run: dropLegacyReviewEdgeTables },
  { filename: "049-cg-symbols-edges-field.sql", sql: SQL_049_CG_SYMBOLS_EDGES_FIELD },
  {
    filename: "050-cg-type-declarations-async-method-count.sql",
    sql: SQL_050_CG_TYPE_DECLARATIONS_ASYNC_METHOD_COUNT,
  },
  { filename: "051-cg-file-edge-reexport-bindings.sql", sql: SQL_051_CG_FILE_EDGE_REEXPORT_BINDINGS },
  { filename: "052-cg-temporal-bundle-rename-sweep.sql", sql: SQL_052_CG_TEMPORAL_BUNDLE_RENAME_SWEEP },
  { filename: "053-cg-residual-call-sites.sql", sql: SQL_053_CG_RESIDUAL_CALL_SITES },
  { filename: "054-cg-method-edges-origin.sql", sql: SQL_054_CG_METHOD_EDGES_ORIGIN },
  { filename: "055-cg-residual-call-sites-receiver.sql", sql: SQL_055_CG_RESIDUAL_CALL_SITES_RECEIVER },
  { filename: "056-cg-file-edges-origin.sql", sql: SQL_056_CG_FILE_EDGES_ORIGIN },
  { filename: "057-cg-run-stats-narrowed.sql", sql: SQL_057_CG_RUN_STATS_NARROWED },
  { filename: "058-cg-residual-external-sites.sql", sql: SQL_058_CG_RESIDUAL_EXTERNAL_SITES },
  { filename: "059-cg-residual-call-sites-reason.sql", sql: SQL_059_CG_RESIDUAL_CALL_SITES_REASON },
  { filename: "060-cg-caller-param-observations.sql", sql: SQL_060_CG_CALLER_PARAM_OBSERVATIONS },
  { filename: "061-cg-residual-receiver-groups.sql", sql: SQL_061_CG_RESIDUAL_RECEIVER_GROUPS },
  { filename: "062-cg-residual-downstream-group.sql", sql: SQL_062_CG_RESIDUAL_DOWNSTREAM_GROUP },
  { filename: "063-cg-residual-class-sets.sql", sql: SQL_063_CG_RESIDUAL_CLASS_SETS },
  { filename: "064-cg-residual-schema-attributes.sql", sql: SQL_064_CG_RESIDUAL_SCHEMA_ATTRIBUTES },
  { filename: "065-cg-residual-calibration.sql", sql: SQL_065_CG_RESIDUAL_CALIBRATION },
  { filename: "066-cg-rustc-driver-status.sql", sql: SQL_066_CG_RUSTC_DRIVER_STATUS },
  // 067 + 068 rebuild one index across two transactions — see 067's docblock.
  { filename: "067-cg-drop-edge-file-target-index.sql", sql: SQL_067_CG_DROP_EDGE_FILE_TARGET_INDEX },
  { filename: "068-cg-create-edge-file-target-index.sql", sql: SQL_068_CG_CREATE_EDGE_FILE_TARGET_INDEX },
  STORAGE_FORMAT_2_MIGRATION,
  { filename: "070-cg-doc-references.sql", sql: SQL_070_CG_DOC_REFERENCES },
  { filename: "071-cg-doc-resolution-keys.sql", sql: SQL_071_CG_DOC_RESOLUTION_KEYS },
  { filename: "072-cg-doc-drift-stamps.sql", sql: SQL_072_CG_DOC_DRIFT_STAMPS },
  { filename: "073-cg-doc-stamps-historical-reset.sql", sql: SQL_073_CG_DOC_STAMPS_HISTORICAL_RESET },
  { filename: "074-cg-drop-legacy-doc-indexes.sql", sql: SQL_074_CG_DROP_LEGACY_DOC_INDEXES },
  { filename: "075-cg-doc-target-snapshots.sql", sql: SQL_075_CG_DOC_TARGET_SNAPSHOTS },
  { filename: "076-cg-env-variables.sql", sql: SQL_076_CG_ENV_VARIABLES },
];
