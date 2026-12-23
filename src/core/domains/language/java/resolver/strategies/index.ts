export { JavaThisMemberSymbolResolutionStrategy } from "./java-this-member.js";
export { JavaFieldTypeSymbolResolutionStrategy } from "./java-field-type.js";
export { JavaLocalBindingSymbolResolutionStrategy } from "./java-local-binding.js";
export {
  JavaImportReceiverSymbolResolutionStrategy,
  javaImportMatchesReceiver,
  mapJavaImportToFile,
} from "./java-import-receiver.js";
export { JavaEnclosingBareCallSymbolResolutionStrategy } from "./java-enclosing-bare-call.js";
export { JavaGlobalShortNameSymbolResolutionStrategy } from "./java-global-short-name.js";
export { resolveByLocalType, lookupEnclosingMember, type ResolverConfig } from "./shared.js";
