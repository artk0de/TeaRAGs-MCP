/**
 * The historical first stamp of a doc section (bd tea-rags-mcp-ltqx3, spec
 * decision 5). Pure.
 *
 * A section with no stored stamp compares each cited target's newest commit
 * with the newest commit of its own text. A target newer than the section is
 * stamped with a sentinel: `historical:<target sha | uncommitted>:<target
 * time | uncommitted>:<section time>`, times in unix seconds. Real target
 * hashes are hex digests, so the sentinel never equals one and the section is
 * dirty under the ordinary "stamp differs from the current hash" rule. The
 * sentinel also carries the cause `review_docs` reports. Otherwise (target not
 * newer, a tie, or no history) the stamp is the current hash.
 */
import type { DocCommit } from "../../../../contracts/types/doc-history.js";

const PREFIX = "historical";
const UNCOMMITTED = "uncommitted";

/** What a historical stamp records: the target's newest commit (`null` = uncommitted) and the section's time. */
export interface HistoricalStamp {
  targetCommit: string | null;
  /** Unix seconds; `null` when the target change is uncommitted. */
  targetTime: number | null;
  sectionTime: number;
}

export function encodeHistoricalStamp(stamp: HistoricalStamp): string {
  const commit = stamp.targetCommit ?? UNCOMMITTED;
  const time = stamp.targetTime === null ? UNCOMMITTED : String(stamp.targetTime);
  return `${PREFIX}:${commit}:${time}:${stamp.sectionTime}`;
}

/** The historical stamp `stampedHash` encodes; `null` for a real hash or any other shape. */
export function decodeHistoricalStamp(stampedHash: string): HistoricalStamp | null {
  const parts = stampedHash.split(":");
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;
  const [, commit, time, section] = parts as [string, string, string, string];
  const sectionTime = Number(section);
  const targetTime = time === UNCOMMITTED ? null : Number(time);
  if (commit === "" || !Number.isFinite(sectionTime) || (targetTime !== null && !Number.isFinite(targetTime))) {
    return null;
  }
  return { targetCommit: commit === UNCOMMITTED ? null : commit, targetTime, sectionTime };
}

/**
 * A section's first stamp for one target: the sentinel when the target's
 * newest commit is newer than the section text (`sectionTime`, unix seconds,
 * `Infinity` when uncommitted), else `currentHash`.
 */
export function historicalFirstStamp(sectionTime: number, target: DocCommit | undefined, currentHash: string): string {
  if (target === undefined || target.time <= sectionTime) return currentHash;
  return encodeHistoricalStamp({
    targetCommit: target.sha,
    targetTime: target.sha === null ? null : target.time,
    sectionTime,
  });
}
