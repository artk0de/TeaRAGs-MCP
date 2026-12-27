import { Document, isMap, isScalar, isSeq } from "yaml";

import type { BoundaryLinterImport } from "../../../contracts/types/boundary-linter.js";
import type { BoundaryPermission } from "../../../contracts/types/boundary-policy.js";
import type { BoundaryPermissionUse } from "../../../domains/trajectory/codegraph/symbols/index.js";

/**
 * Imported linter rules in the format of `boundaries.yml`. A linter says what is
 * forbidden, never that a permission was meant, so each permission carries a
 * comment with its use. `uses` is `undefined` when there is no index to count in.
 */
export function renderBoundaryDraft(
  linterId: string,
  { ruleSet, untranslated }: BoundaryLinterImport,
  uses: readonly BoundaryPermissionUse[] | undefined,
): string {
  const document = new Document({
    version: 1,
    layers: Object.fromEntries(
      ruleSet.layers.map(({ name, paths, isolated, mayDependOn }) => [
        name,
        { paths, ...(isolated ? { isolated } : {}), mayDependOn: mayDependOn.map(permissionEntry) },
      ]),
    ),
    ...(ruleSet.exceptions.length > 0 ? { exceptions: ruleSet.exceptions } : {}),
  });

  for (const { name, mayDependOn } of ruleSet.layers) {
    mayDependOn.forEach(({ layer }, index) => {
      const entry = document.getIn(["layers", name, "mayDependOn", index], true);
      if (!isScalar(entry) && !isMap(entry)) return;
      entry.comment = ` ${describeUse(uses, name, layer)}`;
      if (isMap(entry)) entry.flow = true;
    });
    const paths = document.getIn(["layers", name, "paths"]);
    if (isSeq(paths)) paths.flow = true;
  }

  document.commentBefore = commentOf([
    `Draft imported from ${linterId} (${ruleSet.source}) by \`tea-rags boundaries import\`.`,
    ruleSet.layers.length === 0
      ? "No layer could be imported. Add at least one layer, then save it as .tea-rags/boundaries.yml."
      : "Review it, then save it as .tea-rags/boundaries.yml.",
    "The first layer that matches a file owns it. A dependency that is not listed is a violation.",
    ...(untranslated.length === 0
      ? []
      : ["", `Rules without a counterpart here (${untranslated.length}):`, ...untranslated.map((rule) => `- ${rule}`)]),
  ]);
  return document.toString({ lineWidth: 0 });
}

function permissionEntry({ layer, typeOnly }: BoundaryPermission): string | BoundaryPermission {
  return typeOnly ? { layer, typeOnly } : layer;
}

function describeUse(uses: readonly BoundaryPermissionUse[] | undefined, layer: string, permission: string): string {
  if (uses === undefined) return "usage unknown";
  const edgeCount = uses.find((use) => use.layer === layer && use.permission === permission)?.edgeCount ?? 0;
  if (edgeCount === 0) return "not forbidden, unused";
  return `used by ${edgeCount} ${edgeCount === 1 ? "edge" : "edges"}`;
}

/** The text `yaml` puts after each `#`. */
function commentOf(lines: readonly string[]): string {
  return lines
    .flatMap((line) => line.split(/\r?\n/))
    .map((line) => ` ${line}`)
    .join("\n");
}
