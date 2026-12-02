import type { GlobalSymbolTable, SymbolDefinition } from "./types/codegraph.js";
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
export function hasAbsoluteTypeReference(ref: TypeRef): boolean {
  switch (ref.form) {
    case "class":
    case "instance":
      return ref.rootAnchored === true || (ref.args?.some(hasAbsoluteTypeReference) ?? false);
    case "container":
      return hasAbsoluteTypeReference(ref.element);
    case "union":
      return ref.members.some(hasAbsoluteTypeReference);
    case "tuple":
      return ref.elements.some(hasAbsoluteTypeReference);
    case "nil":
      return false;
  }
}

/** Materialize once against the complete declaration table; a missing root supplies no fact. */
export function materializeAbsoluteTypeReference(
  ref: TypeRef,
  declared: (name: string) => boolean,
): TypeRef | undefined {
  switch (ref.form) {
    case "class":
    case "instance": {
      if (ref.rootAnchored && !declared(ref.name)) return undefined;
      const { rootAnchored: _root, ...type } = ref;
      if (ref.args === undefined) return type;
      const args = ref.args.map((arg) => materializeAbsoluteTypeReference(arg, declared));
      return args.every((arg) => arg !== undefined) ? { ...type, args } : undefined;
    }
    case "container": {
      const element = materializeAbsoluteTypeReference(ref.element, declared);
      return element === undefined ? undefined : { form: "container", element };
    }
    case "union": {
      const members = ref.members.map((member) => materializeAbsoluteTypeReference(member, declared));
      return members.every((member) => member !== undefined) ? { form: "union", members } : undefined;
    }
    case "tuple": {
      const elements = ref.elements.map((element) => materializeAbsoluteTypeReference(element, declared));
      return elements.every((element) => element !== undefined) ? { form: "tuple", elements } : undefined;
    }
    case "nil":
      return ref;
  }
}
