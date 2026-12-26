import type {
  BoundaryFileOwnership,
  BoundaryLinterAdapter,
  BoundaryLinterDetection,
  BoundaryLinterImport,
  BoundaryLinterRenderFacts,
  BoundaryLinterRendering,
  BoundaryLinterVerification,
} from "../../../contracts/types/boundary-linter.js";
import type { BoundaryPolicy } from "../../../contracts/types/boundary-policy.js";
import { detectEslintConfig } from "./detect.js";
import { importEslintRestrictions } from "./import-rules.js";
import { readEslintRenderFacts } from "./render-facts.js";
import { renderEslintBoundaries } from "./render.js";
import { verifyEslintBoundaries } from "./verify.js";

/** `detect`, `readRenderFacts` and `render` execute no project code. */
export class EslintBoundaryLinterAdapter implements BoundaryLinterAdapter {
  readonly id = "eslint";

  detect(root: string, ownsFile?: BoundaryFileOwnership): BoundaryLinterDetection {
    return detectEslintConfig(root, ownsFile);
  }

  readRenderFacts(root: string, ownsFile?: BoundaryFileOwnership): BoundaryLinterRenderFacts {
    return readEslintRenderFacts(root, ownsFile);
  }

  render(policy: BoundaryPolicy, facts: BoundaryLinterRenderFacts): BoundaryLinterRendering {
    return renderEslintBoundaries(policy, facts);
  }

  /** Executes the project's ESLint config: only for an explicit CLI command. */
  async importRules(root: string): Promise<BoundaryLinterImport> {
    return importEslintRestrictions(root);
  }

  /** Executes the project's ESLint config: only for an explicit CLI command. */
  async verify(root: string, policy: BoundaryPolicy): Promise<BoundaryLinterVerification> {
    return verifyEslintBoundaries(root, policy);
  }
}
