/**
 * Which regular expressions a recipe trigger may use (bd tea-rags-mcp-hyp8y.6).
 * JavaScript backtracks, so the cost of a pattern on one line is bounded here,
 * when the recipe is parsed, and by the prefix of the line that
 * `recipeTriggerMatcher` tests. With a prefix of n characters an accepted
 * pattern has at most n³/6 × `PATTERN_MAX_BRANCHING` ways to fail; without the group
 * rule that number is exponential in n.
 */

const PATTERN_MAX_LENGTH = 200;
/** Fewer guaranteed characters turn up in nearly any diff, as for a plain trigger. */
const PATTERN_MIN_LITERALS = 3;
/** Each unbounded repeat multiplies the cost by the length of the line. */
const PATTERN_MAX_UNBOUNDED = 2;
/** Alternatives, optional parts and counted repeats multiply it once more; a list of triggers spells the rest. */
const PATTERN_MAX_BRANCHING = 4;

/** `*`, `+`, `?`, `{n}`, `{n,}` or `{n,m}`, lazy or not. */
const QUANTIFIER = /(?:([*+?])|\{(\d+)(?:(,)(\d*))?\})\??/y;
const ESCAPED_CLASS_OR_BOUNDARY = /[dDwWsSbBt]/;

/** What one part of a pattern adds to the cost of the whole. */
interface TriggerPatternCost {
  /** Literal characters that every match of the part holds, white space aside. */
  literals: number;
  /** Ways through its alternatives, optional parts and counted repeats. */
  ways: number;
  unbounded: number;
  /** The part holds a quantifier or an alternative, so repeating it is exponential. */
  branches: boolean;
}

const NO_COST: TriggerPatternCost = { literals: 0, ways: 1, unbounded: 0, branches: false };

/** Why a recipe may not use `source` as a trigger pattern; undefined when it may. */
export function findTriggerPatternDefect(source: string): string | undefined {
  if (source.length > PATTERN_MAX_LENGTH) {
    return `has ${source.length} characters, at most ${PATTERN_MAX_LENGTH} allowed`;
  }
  try {
    new RegExp(source);
  } catch (error) {
    return `is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`;
  }
  const scan = new TriggerPatternScan(source);
  const { literals, ways, unbounded } = scan.cost();
  if (scan.defect !== undefined) return scan.defect;
  if (literals < PATTERN_MIN_LITERALS) {
    return `must hold at least ${PATTERN_MIN_LITERALS} literal characters in every match, white space not counted`;
  }
  if (unbounded > PATTERN_MAX_UNBOUNDED) {
    return `has ${unbounded} unbounded repeats, at most ${PATTERN_MAX_UNBOUNDED} allowed`;
  }
  if (ways > PATTERN_MAX_BRANCHING) {
    return `branches ${ways} ways (alternatives, optional parts and counted repeats multiply), at most ${PATTERN_MAX_BRANCHING} allowed`;
  }
  return undefined;
}

/** One pass over a pattern that compiles: adds up its cost and stops at the first construct a trigger may not use. */
class TriggerPatternScan {
  defect: string | undefined;
  private position = 0;

  constructor(private readonly source: string) {}

  /** Cost of the alternatives from here up to the closing bracket or the end. */
  cost(): TriggerPatternCost {
    let total = this.sequenceCost();
    while (this.defect === undefined && this.source[this.position] === "|") {
      this.position++;
      const next = this.sequenceCost();
      total = {
        literals: Math.min(total.literals, next.literals),
        ways: total.ways + next.ways,
        unbounded: total.unbounded + next.unbounded,
        branches: true,
      };
    }
    return total;
  }

  private sequenceCost(): TriggerPatternCost {
    let total = NO_COST;
    while (this.defect === undefined && this.position < this.source.length && !this.at("|", ")")) {
      const part = this.quantifiedCost(this.atomCost());
      total = {
        literals: total.literals + part.literals,
        ways: total.ways * part.ways,
        unbounded: total.unbounded + part.unbounded,
        branches: total.branches || part.branches,
      };
    }
    return total;
  }

  private atomCost(): TriggerPatternCost {
    const character = this.source[this.position++];
    switch (character) {
      case "(":
        return this.groupCost();
      case "[":
        return this.characterClassCost();
      case "\\":
        return this.escapeCost();
      case "$":
        // Only the start of a long line is tested, so its end cannot be anchored.
        return this.reject(
          "holds an unescaped `$`: write `\\$` for the character, the end of a line cannot be matched",
        );
      case ".":
      case "^":
        return NO_COST;
      default:
        return literalCost(character);
    }
  }

  private groupCost(): TriggerPatternCost {
    if (this.source[this.position] === "?") {
      if (/^\?<?[=!]/.test(this.source.slice(this.position))) {
        return this.reject("holds a lookaround, which is not allowed");
      }
      if (!this.source.startsWith("?:", this.position)) return this.reject("may group with `(...)` and `(?:...)` only");
      this.position += 2;
    }
    const cost = this.cost();
    this.position++;
    return cost;
  }

  private characterClassCost(): TriggerPatternCost {
    while (this.source[this.position] !== "]") this.position += this.source[this.position] === "\\" ? 2 : 1;
    this.position++;
    return NO_COST;
  }

  private escapeCost(): TriggerPatternCost {
    const character = this.source[this.position++];
    if (/[1-9k]/.test(character)) return this.reject("holds a backreference, which is not allowed");
    if (ESCAPED_CLASS_OR_BOUNDARY.test(character)) return NO_COST;
    if (/\w/.test(character)) return this.reject(`holds the escape \`\\${character}\`, which is not supported`);
    return literalCost(character);
  }

  private quantifiedCost(atom: TriggerPatternCost): TriggerPatternCost {
    QUANTIFIER.lastIndex = this.position;
    const match = QUANTIFIER.exec(this.source);
    if (match === null || this.defect !== undefined) return atom;
    this.position = QUANTIFIER.lastIndex;
    if (atom.branches) return this.reject("holds a quantified group with a quantifier or an alternative inside");

    const { min, max } = repeatRange(match);
    return {
      literals: min === 0 ? 0 : atom.literals,
      // A counted part is walked again on every way that reaches it, so its length counts too.
      ways: max === Infinity ? Math.max(1, min) : Math.max(max, max - min + 1),
      unbounded: max === Infinity ? 1 : 0,
      branches: true,
    };
  }

  private at(...characters: string[]): boolean {
    return characters.includes(this.source[this.position]);
  }

  private reject(defect: string): TriggerPatternCost {
    this.defect = defect;
    return NO_COST;
  }
}

function literalCost(character: string): TriggerPatternCost {
  return /\s/.test(character) ? NO_COST : { ...NO_COST, literals: 1 };
}

function repeatRange([, sign, least, comma, most]: RegExpExecArray): { min: number; max: number } {
  if (sign !== undefined) return { min: sign === "+" ? 1 : 0, max: sign === "?" ? 1 : Infinity };
  const min = Number(least);
  if (comma === undefined) return { min, max: min };
  return { min, max: most === "" ? Infinity : Number(most) };
}
