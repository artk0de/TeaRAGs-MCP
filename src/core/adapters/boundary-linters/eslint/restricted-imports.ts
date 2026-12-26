/**
 * The `no-restricted-imports` settings of one resolved ESLint config, judged on
 * import text exactly as the core rule and the typescript-eslint rule do.
 */

import type { ResolvedEslintConfig } from "./project-eslint.js";

const CORE_RULE = "no-restricted-imports";
const TYPESCRIPT_RULE = "@typescript-eslint/no-restricted-imports";

/** Ordered by strictness. */
export const IMPORT_VERDICT = { allowed: 0, typeOnly: 1, forbidden: 2 } as const;
export type ImportVerdict = (typeof IMPORT_VERDICT)[keyof typeof IMPORT_VERDICT];

/** One `paths` name, `group` element or `regex`. */
interface RestrictedImportPattern {
  text: string;
  matches: (specifier: string) => boolean;
}

/** One entry of a rule's `paths` or `patterns`. */
export interface ImportRestriction {
  /** The rule id and the entry as the config states it, without its message. */
  text: string;
  /** The patterns that forbid; a `group`'s negations act only through `matches`. */
  patterns: readonly RestrictedImportPattern[];
  matches: (specifier: string) => boolean;
  /** False for an exact package name, which no import of one file by another spells. */
  canMatchRelative: boolean;
}

interface JudgedRestriction extends ImportRestriction {
  allowsTypeImports: boolean;
  /** Restricts single exports, which a file edge cannot carry. */
  isPartial: boolean;
}

export interface RestrictedImports {
  /** Restrictions of whole modules that fail the lint run. */
  restrictions: readonly ImportRestriction[];
  untranslated: readonly { text: string; reason: string }[];
  judge: (specifier: string) => ImportVerdict;
}

/** The `ignore` package, which both rules match groups with. */
export type IgnoreFactory = (options: { allowRelativePaths: boolean; ignorecase: boolean }) => {
  add: (patterns: readonly string[]) => { ignores: (path: string) => boolean };
};

interface RestrictionOptions {
  name?: string;
  group?: readonly string[];
  regex?: string;
  caseSensitive?: boolean;
  allowTypeImports?: boolean;
  message?: string;
  importNames?: readonly string[];
  allowImportNames?: readonly string[];
  importNamePattern?: string;
  allowImportNamePattern?: string;
}

interface RestrictedImportsOptions {
  paths?: readonly (string | RestrictionOptions)[];
  patterns?: readonly string[] | readonly RestrictionOptions[];
}

/** The settings of both rules, for telling configs with the same restrictions apart from others. */
export function restrictedImportsKey({ rules = {} }: ResolvedEslintConfig): string {
  return JSON.stringify([rules[CORE_RULE], rules[TYPESCRIPT_RULE]]);
}

export function readRestrictedImports(
  { rules = {} }: ResolvedEslintConfig,
  createIgnore: IgnoreFactory,
): RestrictedImports {
  const untranslated: { text: string; reason: string }[] = [];
  const readRule = (ruleId: string): JudgedRestriction[] => {
    const [severity, ...options] = rules[ruleId] ?? [];
    if (severity === undefined || severity === 0 || severity === "off") return [];
    const restrictions = readEntries(options).map((entry) => toRestriction(ruleId, entry, createIgnore));
    if (severity === 1 || severity === "warn") {
      const reason = "only a warning, while every declared boundary is an error";
      untranslated.push(...restrictions.map(({ text }) => ({ text, reason })));
      return [];
    }
    for (const { text, isPartial } of restrictions) {
      if (isPartial) untranslated.push({ text, reason: "restricts only some of the module's exports" });
    }
    return restrictions;
  };
  const coreRestrictions = readRule(CORE_RULE);
  const typescriptRestrictions = readRule(TYPESCRIPT_RULE);

  return {
    restrictions: [...coreRestrictions, ...typescriptRestrictions].filter(({ isPartial }) => !isPartial),
    untranslated,
    judge: (specifier) => {
      const inCore = coreRestrictions.filter(({ isPartial, matches }) => !isPartial && matches(specifier));
      const inTypescript = typescriptRestrictions.filter(({ matches }) => matches(specifier));
      return Math.max(
        verdictOf(
          inCore.length > 0,
          inCore.every(({ allowsTypeImports }) => allowsTypeImports),
        ),
        // Here one matching entry that allows type imports allows them for all the others.
        verdictOf(
          inTypescript.some(({ isPartial }) => !isPartial),
          inTypescript.some(({ allowsTypeImports }) => allowsTypeImports),
        ),
      ) as ImportVerdict;
    },
  };
}

function verdictOf(isRestricted: boolean, allowsTypeImports: boolean): ImportVerdict {
  if (!isRestricted) return IMPORT_VERDICT.allowed;
  return allowsTypeImports ? IMPORT_VERDICT.typeOnly : IMPORT_VERDICT.forbidden;
}

/** Both option forms: a list of paths, or one object with `paths` and `patterns`. */
function readEntries(options: readonly unknown[]): RestrictionOptions[] {
  const [first] = options;
  const hasBothLists =
    typeof first === "object" && first !== null && (Object.hasOwn(first, "paths") || Object.hasOwn(first, "patterns"));
  const { paths = [], patterns = [] } = (hasBothLists ? first : { paths: options }) as RestrictedImportsOptions;
  const isGroup = (list: readonly unknown[]): list is readonly string[] => typeof list[0] === "string";
  return [
    ...paths.map((path) => (typeof path === "string" ? { name: path } : path)),
    ...(isGroup(patterns) ? [{ group: patterns }] : patterns),
  ];
}

function toRestriction(ruleId: string, entry: RestrictionOptions, createIgnore: IgnoreFactory): JudgedRestriction {
  const { message: _message, ...stated } = entry;
  const { name, group, regex, caseSensitive = false, allowTypeImports = false } = entry;
  const compileGroup = (patterns: readonly string[]): ((specifier: string) => boolean) => {
    const matcher = createIgnore({ allowRelativePaths: true, ignorecase: !caseSensitive }).add(patterns);
    return (specifier) => matcher.ignores(specifier);
  };
  const base = {
    allowsTypeImports: allowTypeImports,
    isPartial: [entry.importNames, entry.allowImportNames, entry.importNamePattern, entry.allowImportNamePattern].some(
      (names) => names !== undefined,
    ),
  };

  if (name !== undefined) {
    const matches = (specifier: string): boolean => specifier === name;
    const isPlainName = Object.keys(stated).length === 1;
    const text = `${ruleId} paths ${JSON.stringify(isPlainName ? name : stated)}`;
    const canMatchRelative = name.startsWith(".");
    return { ...base, text, matches, canMatchRelative, patterns: [{ text: JSON.stringify(name), matches }] };
  }
  const text = `${ruleId} patterns ${JSON.stringify(stated)}`;
  if (group !== undefined) {
    const forbidding = group.filter((pattern) => !pattern.startsWith("!"));
    return {
      ...base,
      text,
      canMatchRelative: true,
      matches: compileGroup(group),
      patterns: forbidding.map((pattern) => ({ text: JSON.stringify(pattern), matches: compileGroup([pattern]) })),
    };
  }
  const expression = new RegExp(regex ?? "", caseSensitive ? "u" : "iu");
  const matches = (specifier: string): boolean => expression.test(specifier);
  return { ...base, text, matches, canMatchRelative: true, patterns: [{ text: JSON.stringify(regex), matches }] };
}
