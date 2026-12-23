/** The answer row of an undocumented env variable (bd tea-rags-mcp-rgogz), shared by `review_docs` and `review_changes`. */
import type { UndocumentedEnvVariable } from "../../../domains/trajectory/codegraph/doc-references/index.js";
import type { UndocumentedEnvVariableRow } from "../../public/dto/doc-drift.js";

/** Read sites a row lists; `readsTotal` counts them all when there are more. */
const ROW_READ_LIMIT = 3;

export function undocumentedEnvRowOf({
  name,
  familyDocumented,
  reads,
}: UndocumentedEnvVariable): UndocumentedEnvVariableRow {
  return {
    name,
    ...(familyDocumented ? { familyDocumented } : {}),
    reads: reads.slice(0, ROW_READ_LIMIT),
    ...(reads.length > ROW_READ_LIMIT ? { readsTotal: reads.length } : {}),
  };
}
