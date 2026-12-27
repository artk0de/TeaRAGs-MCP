/**
 * The names a JVM file uses, less those it declares or imports itself - what a
 * wildcard import may have brought in (`FileExtraction.packageQualifiedNames`,
 * bd tea-rags-mcp-d9z2r.2). The grammar decides where a name stands; this side
 * keeps the subtraction the two languages share. A name declared anywhere in the
 * file counts as declared everywhere in it: that loses an edge, never adds one.
 */
export class JvmUsedNames {
  private readonly types = new Set<string>();
  private readonly values = new Set<string>();
  private readonly members = new Set<string>();
  private readonly typeEvidence = new Set<string>();
  private readonly declaredTypes = new Set<string>();
  private readonly declaredValues = new Set<string>();
  private readonly declaredFunctions = new Set<string>();

  useType(name: string): void {
    this.types.add(name);
  }

  /** A type the file names without a lookup by the imports: the `Entry` of `Map.Entry`, the type of a literal. */
  mentionType(name: string): void {
    this.typeEvidence.add(name);
  }

  /** A name in expression position: a value, a callee or the type a static member is read off. */
  useValue(name: string): void {
    this.values.add(name);
  }

  /** `name` in `receiver.name`. */
  useMember(name: string): void {
    this.members.add(name);
  }

  declareType(name: string): void {
    this.declaredTypes.add(name);
  }

  declareValue(name: string): void {
    this.declaredValues.add(name);
  }

  declareFunction(name: string): void {
    this.declaredFunctions.add(name);
  }

  /** Every type the file has in hand, sorted, whichever way its name got there. */
  mentionedTypeNames(): string[] {
    const values = [...this.values].filter((name) => /^\p{Lu}/u.test(name));
    return [...new Set([...this.types, ...this.typeEvidence, ...this.declaredTypes, ...values])].sort();
  }

  /** Bare names, then `.member` names, sorted; `importedNames` are bound by explicit imports. */
  wildcardNames(importedNames: ReadonlySet<string>): string[] {
    const isForeign = (name: string, ...declared: ReadonlySet<string>[]): boolean =>
      ![importedNames, ...declared].some((names) => names.has(name));
    const names = [
      ...[...this.types].filter((name) => isForeign(name, this.declaredTypes)),
      ...[...this.values].filter((name) =>
        isForeign(name, this.declaredTypes, this.declaredValues, this.declaredFunctions),
      ),
      ...[...this.members].filter((name) => isForeign(name, this.declaredFunctions)).map((name) => `.${name}`),
    ];
    return [...new Set(names)].sort();
  }
}
