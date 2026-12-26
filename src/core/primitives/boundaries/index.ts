/**
 * Declared layer boundaries — primitives layer (`core/primitives/`), I/O-free:
 * the one mechanism that decides whether a file edge respects a
 * `BoundaryPolicy`. Consumers import this barrel, never a file behind it.
 */

export { boundaryGlobPattern, boundarySlicePattern, compileBoundaryPolicy } from "./boundary-policy.js";
