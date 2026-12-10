import { identifierEntry } from "../../../../contracts/identifier-record.js";
import type { CallContext } from "../../../../contracts/types/codegraph.js";
import { collectAncestorChain, resolveConstant } from "./strategies/index.js";

const LOCAL_NAME = /^[a-z_]\w*$/;
const CONSTANT_HEAD = /^(?:::)?[A-Z]/;
const TOP_LEVEL_SCOPE = /^::/;
/** Locals followed back through other locals (`b = a.normalize`, `a = Lib.parse`). */
const MAX_LOCAL_HOPS = 3;

/**
 * bd tea-rags-mcp-m99j1.2.6 — does `local`, at `atLine`, hold a value a library
 * produced, with no project definition of `member` reachable from it?
 *
 * Every write of the local in the body must be a block-less call rooted at a
 * constant no project file declares (`Nokogiri::HTML5.fragment(html)`), or at a
 * local that itself qualifies (`original.normalize`); the value seen at the call
 * comes from a straight-line write above it, so no parameter or branch value
 * reaches it. A block-taking call answers with the block's value
 * (`Timeout.timeout { ... }`) and is no evidence.
 *
 * A project definition of the member is reachable when it sits under the root
 * constant's top namespace (a patch, or a project class the library returns,
 * like a registered adapter) or on a class inheriting from that namespace.
 */
export function localHoldsExternalReturn(local: string, member: string, atLine: number, ctx: CallContext): boolean {
  const roots = externalReturnRoots(local, atLine, ctx, MAX_LOCAL_HOPS);
  if (roots === undefined) return false;
  const namespaces = new Set(roots.map(topNamespace));
  return !ctx.symbolTable.lookupByShortName(member).some((def) => {
    const owner = def.scope.join("::");
    if (owner === "") return false;
    return [owner, ...collectAncestorChain(owner, ctx)].some((name) => namespaces.has(topNamespace(name)));
  });
}

function externalReturnRoots(local: string, atLine: number, ctx: CallContext, hops: number): string[] | undefined {
  if (hops === 0 || !LOCAL_NAME.test(local)) return undefined;
  if (identifierEntry(ctx.localBindings, local) !== undefined) return undefined;
  const entries = identifierEntry(ctx.callResultBindings, local);
  const writes = identifierEntry(ctx.localAssignmentLines, local);
  if (entries === undefined || entries.length === 0 || writes === undefined) return undefined;
  if (writes.some((line) => !entries.some((entry) => entry.line === line))) return undefined;
  const reaching = entries.some(
    (entry) =>
      entry.unconditionalUntilLine !== undefined &&
      (entry.endLine ?? entry.line) < atLine &&
      atLine <= entry.unconditionalUntilLine,
  );
  if (!reaching) return undefined;
  const roots: string[] = [];
  for (const entry of entries) {
    if (entry.coalesces === true || entry.takesBlock === true) return undefined;
    const head = entry.callee.split(".")[0] ?? "";
    if (CONSTANT_HEAD.test(head)) {
      const constant = head.replace(TOP_LEVEL_SCOPE, "");
      if (resolveConstant(constant, ctx) !== null) return undefined;
      roots.push(constant);
      continue;
    }
    const inner = externalReturnRoots(head, entry.line, ctx, hops - 1);
    if (inner === undefined) return undefined;
    roots.push(...inner);
  }
  return roots;
}

function topNamespace(name: string): string {
  return name.replace(TOP_LEVEL_SCOPE, "").split("::")[0] ?? name;
}
