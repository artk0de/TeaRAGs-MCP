import type { FileExtraction, GlobalSymbolTable, SymbolDefinition } from "./types/codegraph.js";
import type { TypeRef } from "./types/language.js";

/** Exact declaration identity: no namespace, file-convention or short-name fallback. */
export function absoluteConstantDeclarations(
  name: string,
  table: GlobalSymbolTable,
  acceptsPath: (path: string) => boolean,
): SymbolDefinition[] {
  if (name.startsWith("::")) return [];
  return table
    .lookup(name)
    .filter(
      (def) =>
        def.fqName === name && (def.symbolKind === "class" || def.symbolKind === "module") && acceptsPath(def.relPath),
    );
}

/** Pending source references are never usable field, local or caller types. */
export function hasPendingTypeReference(ref: TypeRef): boolean {
  switch (ref.form) {
    case "class":
    case "instance":
      return (
        ref.rootAnchored === true ||
        ref.associationScope !== undefined ||
        (ref.args?.some(hasPendingTypeReference) ?? false)
      );
    case "container":
      return hasPendingTypeReference(ref.element);
    case "union":
      return ref.members.some(hasPendingTypeReference);
    case "tuple":
      return ref.elements.some(hasPendingTypeReference);
    case "nil":
      return false;
  }
}

/** Materialize once against the complete declaration table; a missing root supplies no fact. */
export function materializeDeclarationTypeReference(
  ref: TypeRef,
  declared: (name: string) => boolean,
): TypeRef | undefined {
  switch (ref.form) {
    case "class":
    case "instance": {
      if (ref.rootAnchored && !declared(ref.name)) return undefined;
      const { rootAnchored: _root, associationScope, ...type } = ref;
      if (!_root && associationScope !== undefined) {
        const scope = associationScope.split("::");
        const candidates = [
          ...scope.map((_, index) => `${scope.slice(0, scope.length - index).join("::")}::${ref.name}`),
          ref.name,
        ];
        type.name = candidates.find(declared) ?? ref.name;
      }
      if (ref.args === undefined) return type;
      const args = ref.args.map((arg) => materializeDeclarationTypeReference(arg, declared));
      return args.every((arg) => arg !== undefined) ? { ...type, args } : undefined;
    }
    case "container": {
      const element = materializeDeclarationTypeReference(ref.element, declared);
      return element === undefined ? undefined : { form: "container", element };
    }
    case "union": {
      const members = ref.members.map((member) => materializeDeclarationTypeReference(member, declared));
      return members.every((member) => member !== undefined) ? { form: "union", members } : undefined;
    }
    case "tuple": {
      const elements = ref.elements.map((element) => materializeDeclarationTypeReference(element, declared));
      return elements.every((element) => element !== undefined) ? { form: "tuple", elements } : undefined;
    }
    case "nil":
      return ref;
  }
}

/** Preserve association lookup origin without changing the walker's public type objects. */
export function withAssociationDeclarationScopes(
  extraction: Pick<
    FileExtraction,
    "language" | "structuredReturnTypes" | "associationTypes" | "associationDeclarationScopes"
  >,
): Record<string, TypeRef> | undefined {
  const source = extraction.structuredReturnTypes;
  if (extraction.language !== "ruby" || source === undefined || extraction.associationTypes === undefined) {
    return source;
  }
  let projected: Record<string, TypeRef> | undefined;
  const annotate = (ref: TypeRef, model: string, owner: string): TypeRef => {
    if ((ref.form === "instance" || ref.form === "class") && ref.name === model && !ref.rootAnchored) {
      return { ...ref, associationScope: owner };
    }
    if (ref.form === "container") {
      const element = annotate(ref.element, model, owner);
      return element === ref.element ? ref : { ...ref, element };
    }
    return ref;
  };
  for (const [owner, readers] of Object.entries(extraction.associationTypes)) {
    for (const [reader, model] of Object.entries(readers)) {
      if (model.includes("::")) continue;
      const key = `${owner}#${reader}`;
      if (extraction.associationDeclarationScopes?.[key] !== owner) continue;
      const ref = source[key];
      if (ref === undefined) continue;
      const scoped = annotate(ref, model, owner);
      if (scoped !== ref) (projected ??= { ...source })[key] = scoped;
    }
  }
  return projected ?? source;
}
