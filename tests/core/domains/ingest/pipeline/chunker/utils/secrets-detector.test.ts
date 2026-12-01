/**
 * The secret gate (`containsSecrets`): what keeps a file out of the index, and the two
 * shapes of literal that are no credential (bd tea-rags-mcp-1s7w6).
 *
 * Ingest skips a NON-TEST file whose content matches; the skip is recorded and shown in the
 * index status (`skippedFiles`, reason `secretsGate`). A false match therefore costs the
 * whole file — its chunks, its symbols, its call edges — so the two exemptions here are
 * narrow on purpose: a template the runtime fills in, and the NAME of a property a
 * constant holds only to hand it to a lookup.
 */
import { describe, expect, it } from "vitest";

import { containsSecrets } from "../../../../../../../src/core/domains/ingest/pipeline/chunker/utils/secrets-detector.js";

describe("containsSecrets", () => {
  it("flags a credential literal assigned to a credential-named variable", () => {
    expect(containsSecrets(`password = "hunter2secret"`)).toBe(true);
    expect(containsSecrets(`DB_PASSWORD = "s3cr3tP@ss"`)).toBe(true);
    expect(containsSecrets(`api_key = "abcdefghijklmnopqrstuvwx"`)).toBe(true);
    expect(containsSecrets(`client_secret = "correct horse battery staple"`)).toBe(true);
    expect(
      containsSecrets(
        `const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"`,
      ),
    ).toBe(true);
  });

  it("flags the known key formats wherever they sit", () => {
    expect(containsSecrets(`STRIPE = "sk_live_abcdefghijklmnopqrstuvwx"`)).toBe(true);
    expect(containsSecrets(`github_token: ghp_abcdefghijklmnopqrstuvwxyz0123456789`)).toBe(true);
    expect(containsSecrets(`-----BEGIN RSA PRIVATE KEY-----\nMIIEow…\n-----END RSA PRIVATE KEY-----`)).toBe(true);
  });

  // bd tea-rags-mcp-1s7w6 — the runtime fills the placeholder in; the literal names no credential.
  it("does not flag a template placeholder: the value is filled in at run time", () => {
    // eslint-disable-next-line no-template-curly-in-string -- the shell placeholder IS the fixture
    expect(containsSecrets('DATABASE_PASSWORD="${DB_PASSWORD}"')).toBe(false); // shell
    expect(containsSecrets(`password = "#{app.config.password}"`)).toBe(false); // Ruby interpolation
    expect(containsSecrets(`password: "{{ vault_database_password }}"`)).toBe(false); // mustache / Helm
    expect(containsSecrets(`password = "%s"`)).toBe(false); // printf-style
  });

  // bd tea-rags-mcp-1s7w6 — Apache Commons Lang's SystemProperties.java: the constant names a
  // system property and the file hands that name to `System.getProperty`. It was the one
  // match that dropped the whole file (0 symbols, 220 call sites) from the index.
  describe("a constant that names a property and is passed to a lookup", () => {
    const NAMES = [
      "class Names {",
      '  static final String JAVA_NET_SOCKS_PASSWORD = "java.net.socks.password";',
      "  static String lookup() { return System.getProperty(JAVA_NET_SOCKS_PASSWORD); }",
      "}",
    ].join("\n");

    it("is no credential", () => {
      expect(containsSecrets(NAMES)).toBe(false);
    });

    it("stays a match without the lookup: a dotted value alone proves nothing", () => {
      expect(
        containsSecrets(
          ["class Names {", '  static final String SOCKET_PASSWORD = "java.net.socks.password";', "}"].join("\n"),
        ),
      ).toBe(true);
    });

    it("stays a match when the value's last segment does not spell the credential word", () => {
      expect(
        containsSecrets(
          [
            "class Auth {",
            '  static final String AUTH_TOKEN = "prod.api.v2.bearer.credential";',
            "  String header() { return authorize(AUTH_TOKEN); }",
            "}",
          ].join("\n"),
        ),
      ).toBe(true);
    });

    it("stays a match for a lowercase variable, however it is used", () => {
      expect(
        containsSecrets(
          [
            "def lookup",
            '  socket_password = "java.net.socks.password"',
            "  System.getProperty(socket_password)",
            "end",
          ].join("\n"),
        ),
      ).toBe(true);
    });

    it("stays a match for a value that merely looks like a name: SCREAMING words are passwords too", () => {
      expect(containsSecrets(`PASSWORD = "SUPER_SECRET_123"`)).toBe(true);
      expect(containsSecrets(`static final String DB_SECRET = "SUPER_SECRET_1234567890"; lookup(DB_SECRET);`)).toBe(
        true,
      );
    });

    it("stays a match for a dotted value whose last segment is no credential word", () => {
      expect(
        containsSecrets(
          [
            "class Hooks {",
            '  static final String STRIPE_SECRET = "whsec_abcdefghijkl.def";',
            "  void verify() { handle(STRIPE_SECRET); }",
            "}",
          ].join("\n"),
        ),
      ).toBe(true);
    });
  });

  it("does not flag ordinary code", () => {
    expect(containsSecrets("const total = items.length;\nexport default total;\n")).toBe(false);
    expect(containsSecrets("")).toBe(false);
  });
});
