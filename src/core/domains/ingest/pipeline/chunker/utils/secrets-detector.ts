/**
 * Basic secret detection in source code via pattern matching.
 *
 * A match keeps a NON-TEST file out of the index whole (`sourceContentSkipReason`);
 * the skip is recorded and listed in the index status under `skippedFiles`. A
 * false negative embeds and stores a credential; a false positive costs one
 * file. So everything that looks like a credential stays a match, with two
 * exemptions that are not credentials (bd tea-rags-mcp-1s7w6): a template the
 * runtime fills in, and the NAME of a property a constant holds only to hand it
 * to a lookup.
 */

/** A quoted literal assigned to a variable whose name spells a credential word; the literal is captured. */
const CREDENTIAL_ASSIGNMENTS: readonly (readonly [RegExp, string])[] = [
  [/(?:api[-_]?key|apikey)\s*=\s*['"]([^'"]{20,})['"]/gi, "key"],
  [/secret\s*=\s*['"]([^'"]{20,})['"]/gi, "secret"],
  [/password\s*=\s*['"]([^'"]{8,})['"]/gi, "password"],
  [/token\s*=\s*['"]([^'"]{20,})['"]/gi, "token"],
];

/** Credential FORMATS, wherever they sit: a private key block, a vendor key prefix. */
const SECRET_MARKERS: readonly RegExp[] = [
  /-----BEGIN\s+(RSA\s+)?PRIVATE\s+KEY-----/,
  /sk_live_[a-zA-Z0-9]{24,}/, // Stripe secret key
  /ghp_[a-zA-Z0-9]{36,}/, // GitHub personal access token
  /AIza[0-9A-Za-z\\-_]{35}/, // Google API key
  /AKIA[0-9A-Z]{16}/, // AWS access key
];

/** A placeholder a shell, Ruby, a template engine or a formatter replaces at run time. */
const TEMPLATE_PLACEHOLDER = /\$\{[^}]*\}|\$[A-Za-z_]\w*|#\{[^}]*\}|\{\{[^}]*\}\}|%[sd]|\{[01]\}/;

/** A configuration key path: identifier segments separated by dots. */
const KEY_PATH = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/;

/** A named constant, the Java / Python / shell spelling of one. */
const SCREAMING_SNAKE = /^[A-Z][A-Z0-9_]*$/;

export function containsSecrets(code: string): boolean {
  if (SECRET_MARKERS.some((marker) => marker.test(code))) return true;
  return CREDENTIAL_ASSIGNMENTS.some(([pattern, word]) => credentialAssigned(code, pattern, word));
}

/** Any assignment of the pattern's shape whose literal is neither a template nor a property name. */
function credentialAssigned(code: string, pattern: RegExp, word: string): boolean {
  for (const match of code.matchAll(pattern)) {
    const literal = match[1] ?? "";
    const at = match.index;
    if (!TEMPLATE_PLACEHOLDER.test(literal) && !propertyNamedForLookup(code, at, match[0], literal, word)) {
      return true;
    }
  }
  return false;
}

/**
 * `JAVA_NET_SOCKS_PASSWORD = "java.net.socks.password"` in a file that calls
 * `System.getProperty(JAVA_NET_SOCKS_PASSWORD)`: the constant names a system
 * property, it does not hold one. Three facts together make that readable — the
 * value is a key path whose last segment spells the credential word, the
 * variable is a named constant, and the file passes that constant to a call.
 * Commons Lang's `SystemProperties.java` matched on exactly this line and left
 * the index with none of its symbols. A value failing any one of the three
 * stays a match: a dotted value by itself proves nothing, and a lowercase
 * variable is how a script holds its credential.
 */
function propertyNamedForLookup(code: string, at: number, matched: string, literal: string, word: string): boolean {
  if (!KEY_PATH.test(literal)) return false;
  const lastSegment = literal.slice(literal.lastIndexOf(".") + 1).toLowerCase();
  if (!lastSegment.endsWith(word)) return false;
  // The whole variable name: left from the `=`, over the whitespace, over the identifier.
  let end = at + matched.indexOf("=");
  while (end > at && /\s/.test(code[end - 1] ?? "")) end -= 1;
  let start = end;
  while (start > 0 && /[\w$]/.test(code[start - 1] ?? "")) start -= 1;
  const name = code.slice(start, end);
  if (!SCREAMING_SNAKE.test(name)) return false;
  return new RegExp(`[(,]\\s*${name}\\s*[,)]`).test(code);
}
