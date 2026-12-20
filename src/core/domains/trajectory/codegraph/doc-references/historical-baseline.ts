/**
 * Decides the first stamps of one completion's new sections from git history
 * (bd tea-rags-mcp-ltqx3, spec decision 5; the rule is `historical-stamp.ts`).
 *
 * Cost: the history is opened at most once per completion and only when a
 * section needs a first stamp. Every path's newest commit comes from ONE pass
 * (`DocHistory#lastCommitByPath`). A doc is blamed for its section times; a
 * symbol target's file is blamed only when the file is newer than the citing
 * section, since a file no newer than the section cannot hold a newer symbol.
 * Each file is blamed at most once per completion. A directory target is
 * dated by its newest membership change — a file added to or deleted from it
 * — from the same pass (`DocHistory#lastMembershipChangeByDirectory`, bd
 * tea-rags-mcp-bwilt); a directory with no such change keeps its current hash.
 *
 * No history (no repo, no git, shallow clone) → every candidate keeps its
 * current hash, as before the baseline existed, and {@link status} says so.
 */
import type { DocCommit, DocHistory } from "../../../../contracts/types/doc-history.js";
import { historicalFirstStamp } from "./historical-stamp.js";
import type { DocDriftTarget } from "./target-key.js";

/** One cited target of a section that has no stored stamp. */
export interface FirstStampCandidate {
  docRelPath: string;
  /** The section's 1-based inclusive line range in the doc as extracted. */
  startLine: number;
  endLine: number;
  targetKey: string;
  /**
   * What the key names. A directory is dated by its membership history
   * (`DocHistory#lastMembershipChangeByDirectory`), a symbol or file by its
   * file's newest commit. Absent → symbol or file, as before directory targets.
   * A surface or lines target is dated like a symbol or file: by its file's
   * newest commit, narrowed by `symbolRanges` when the caller supplies them.
   */
  targetKind?: DocDriftTarget["kind"];
  targetRelPath: string;
  /** A symbol target's 1-based inclusive definition ranges; absent for a file target. */
  symbolRanges?: readonly { startLine: number; endLine: number }[];
  currentHash: string;
}

/** `unused` = nothing asked for a first stamp; `unavailable` = asked, no history to answer from. */
export type DocHistoryBaselineStatus = "unused" | "git" | "unavailable";

export class DocHistoricalBaseline {
  private state: DocHistoryBaselineStatus = "unused";
  private history: Promise<DocHistory | undefined> | undefined;
  private lastCommits: Promise<ReadonlyMap<string, DocCommit>> | undefined;
  private membershipChanges: Promise<ReadonlyMap<string, DocCommit>> | undefined;
  private readonly blames = new Map<string, Promise<readonly DocCommit[] | undefined>>();

  constructor(private readonly open: () => Promise<DocHistory | undefined>) {}

  /** The key {@link decide} answers a candidate under. */
  static candidateKey(docRelPath: string, startLine: number, targetKey: string): string {
    return `${docRelPath}\u0000${startLine}\u0000${targetKey}`;
  }

  get status(): DocHistoryBaselineStatus {
    return this.state;
  }

  /** Each candidate's first stamp under {@link candidateKey}: a historical sentinel or its current hash. */
  async decide(candidates: readonly FirstStampCandidate[]): Promise<Map<string, string>> {
    const decided = new Map<string, string>();
    if (candidates.length === 0) return decided;
    const history = await (this.history ??= this.open());
    this.state = history ? "git" : "unavailable";
    for (const candidate of candidates) {
      const key = DocHistoricalBaseline.candidateKey(candidate.docRelPath, candidate.startLine, candidate.targetKey);
      decided.set(key, history ? await this.firstStamp(history, candidate) : candidate.currentHash);
    }
    return decided;
  }

  private async firstStamp(history: DocHistory, candidate: FirstStampCandidate): Promise<string> {
    const lastCommits = await (this.lastCommits ??= history.lastCommitByPath());
    const targetChange =
      candidate.targetKind === "directory"
        ? (await (this.membershipChanges ??= history.lastMembershipChangeByDirectory())).get(candidate.targetRelPath)
        : lastCommits.get(candidate.targetRelPath);
    if (targetChange === undefined) return candidate.currentHash;
    const sectionTime = await this.newestOf(history, candidate.docRelPath, [candidate], lastCommits);
    if (targetChange.time <= sectionTime.time) return candidate.currentHash;
    const target = candidate.symbolRanges
      ? await this.newestOf(history, candidate.targetRelPath, candidate.symbolRanges, lastCommits)
      : targetChange;
    return historicalFirstStamp(sectionTime.time, target, candidate.currentHash);
  }

  /**
   * The newest commit over `ranges` of `relPath`'s blame. A file that cannot
   * be blamed (untracked) falls back to the file's own newest commit, else to
   * uncommitted. The working-tree blame names every line the file has
   * (uncommitted ones included), so a line it lacks — the empty line after a
   * final newline — does not exist and is skipped.
   */
  private async newestOf(
    history: DocHistory,
    relPath: string,
    ranges: readonly { startLine: number; endLine: number }[],
    lastCommits: ReadonlyMap<string, DocCommit>,
  ): Promise<DocCommit> {
    let blame = this.blames.get(relPath);
    if (blame === undefined) {
      blame = history.blameLines(relPath);
      this.blames.set(relPath, blame);
    }
    const lines = await blame;
    if (lines === undefined) return lastCommits.get(relPath) ?? { sha: null, time: Number.POSITIVE_INFINITY };
    let newest: DocCommit = { sha: null, time: Number.NEGATIVE_INFINITY };
    for (const { startLine, endLine } of ranges) {
      for (let line = startLine; line <= endLine; line++) {
        const commit = lines[line - 1];
        if (commit !== undefined && commit.time > newest.time) newest = commit;
      }
    }
    return newest.time === Number.NEGATIVE_INFINITY ? (lastCommits.get(relPath) ?? newest) : newest;
  }
}
