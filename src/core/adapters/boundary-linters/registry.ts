import type {
  BoundaryFileOwnership,
  BoundaryLinterAdapter,
  BoundaryLinterDetection,
} from "../../contracts/types/boundary-linter.js";

export interface DetectedBoundaryLinter {
  adapter: BoundaryLinterAdapter;
  detection: BoundaryLinterDetection;
}

/** The known boundary linters, in the order they were given. */
export class BoundaryLinterRegistry {
  private readonly adaptersById: ReadonlyMap<string, BoundaryLinterAdapter>;

  constructor(adapters: readonly BoundaryLinterAdapter[]) {
    const adaptersById = new Map<string, BoundaryLinterAdapter>();
    for (const adapter of adapters) {
      if (adaptersById.has(adapter.id)) throw new Error(`Duplicate boundary linter id "${adapter.id}"`);
      adaptersById.set(adapter.id, adapter);
    }
    this.adaptersById = adaptersById;
  }

  /** The linters `root` configures. Unsupported ones are kept, so a caller can say why they are not served. */
  detected(root: string, ...ownership: [ownsFile?: BoundaryFileOwnership]): readonly DetectedBoundaryLinter[] {
    return [...this.adaptersById.values()]
      .map((adapter) => ({ adapter, detection: adapter.detect(root, ...ownership) }))
      .filter(({ detection }) => detection.state !== "absent");
  }

  get(id: string): BoundaryLinterAdapter | undefined {
    return this.adaptersById.get(id);
  }
}
