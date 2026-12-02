import {
  resolveLocalBinding,
  type CallContext,
  type CallRef,
  type DispatchFanoutOutcome,
  type InheritanceKind,
} from "../../../../../contracts/types/codegraph.js";
import type { DispatchResolverComponent } from "../../../../../contracts/types/language.js";
import { ConeDispatchResolver, typeRefReceiverForm } from "../../../kernel/index.js";
import { RubyConeTypeLocator } from "./ruby-cone-type-locator.js";
import { CONE_MAX_DEFAULT, symbolIdIsClassMethod, symbolIdIsInstanceMethod, type ResolverConfig } from "./shared.js";

/**
 * Ruby binding of the generic CHA cone-dispatch engine (bd tea-rags-mcp-2jet
 * variant A, generalized in f10y). A thin wrapper: it composes the
 * language-neutral `ConeDispatchResolver` with the Ruby-specific
 * `RubyConeTypeLocator` (Zeitwerk constant resolution + qualified owner
 * override match) and the Ruby cone cap (`cfg.coneMax`, env
 * `CODEGRAPH_RB_CONE_MAX`, default 8). The whole CHA algorithm —
 * descendants ∩ override, K-threshold, cone / poly-base fan-out, confidence —
 * lives in the engine; this wrapper selects Ruby method and inheritance sides.
 *
 * Observed unions never expand through CHA when none of their arms resolve.
 */
export class RubyConeDispatchResolver implements DispatchResolverComponent {
  private readonly engine: ConeDispatchResolver;
  private readonly classEngine: ConeDispatchResolver;

  /** `memberForm`: see {@link RubyConeTypeLocator} — a class-valued receiver cones over `Type.m` only. */
  constructor(cfg: ResolverConfig, memberForm?: (symbolId: string, member: string) => boolean) {
    this.engine = new ConeDispatchResolver(
      new RubyConeTypeLocator(cfg, memberForm ?? symbolIdIsInstanceMethod),
      cfg.coneMax ?? CONE_MAX_DEFAULT,
    );
    this.classEngine = memberForm
      ? this.engine
      : new ConeDispatchResolver(new RubyConeTypeLocator(cfg, symbolIdIsClassMethod), cfg.coneMax ?? CONE_MAX_DEFAULT);
  }

  resolveDispatch(call: CallRef, ctx: CallContext): DispatchFanoutOutcome {
    // Inferred module and class bounds both retain their possible runtime types.
    // Explicit unions are handled earlier using only their observed arms.
    const binding = call.receiver
      ? resolveLocalBinding(ctx.localBindings, call.receiver, call.startLine, call.startColumn)
      : undefined;
    // The union component has already tried every observed arm. Its miss or
    // cap must not reinterpret the first arm as an open hierarchy bound.
    // Match union dispatch's receiver normalization: [T, nil] still calls T.
    const receiverType = typeRefReceiverForm(binding?.typeRef);
    if (receiverType?.form === "union") {
      return { kind: "edges", edges: [] };
    }
    const engine = binding?.valueKind === "class" ? this.classEngine : this.engine;
    const { hierarchy } = ctx;
    if (!hierarchy) return engine.resolveDispatch(call, ctx);
    // `extend` changes a singleton class, not the type of its instances.
    const kinds: readonly InheritanceKind[] =
      binding?.valueKind === "class" ? ["super"] : ["super", "include", "prepend"];
    return engine.resolveDispatch(call, {
      ...ctx,
      hierarchy: {
        getAncestors: (name, opts) => hierarchy.getAncestors(name, { ...opts, kinds }),
        getDescendants: (name, opts) => hierarchy.getDescendants(name, { ...opts, kinds }),
      },
    });
  }
}
