import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CanonicalJsonError,
  canonicalizeJson,
} from "../../packages/core/dist/canonical/index.js";
import {
  assertSha256Digest,
  isSha256Digest,
  sha256Bytes,
  sha256Canonical,
  sha256File,
  verifySha256Bytes,
  verifySha256Canonical,
  verifySha256File,
} from "../../packages/core/dist/digest/index.js";
import {
  UUID_NAMESPACE_DNS,
  uuidV5,
} from "../../packages/core/dist/ids/index.js";
import {
  assertBoundary,
  assertNoCredentials,
  validateBoundary,
} from "../../packages/core/dist/privacy/index.js";

describe("canonical JSON", () => {
  it("sorts object keys recursively while preserving array order", () => {
    expect(
      canonicalizeJson({
        zebra: [{ two: 2, one: 1 }, "second"],
        alpha: { delta: true, beta: null },
      }),
    ).toBe(
      '{"alpha":{"beta":null,"delta":true},"zebra":[{"one":1,"two":2},"second"]}',
    );
  });

  it("uses deterministic JSON primitive encoding", () => {
    expect(
      canonicalizeJson({
        negativeZero: -0,
        number: 1.5,
        text: "line\nbreak",
      }),
    ).toBe('{"negativeZero":0,"number":1.5,"text":"line\\nbreak"}');
  });

  it.each([
    ["non-finite number", Number.POSITIVE_INFINITY],
    ["undefined", undefined],
    ["function", () => undefined],
    ["symbol", Symbol("neutral")],
    ["bigint", 1n],
  ])("rejects %s", (_label, value) => {
    expect(() => canonicalizeJson({ value })).toThrow(CanonicalJsonError);
  });

  it("rejects cycles but permits repeated non-cyclic references", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalizeJson(cyclic)).toThrow(/Cyclic values/);

    const shared = { value: 1 };
    expect(canonicalizeJson({ left: shared, right: shared })).toBe(
      '{"left":{"value":1},"right":{"value":1}}',
    );
  });

  it("rejects sparse arrays and symbol-keyed objects", () => {
    const sparse = Array<string>(1);
    expect(() => canonicalizeJson(sparse)).toThrow(/Sparse arrays/);

    const symbolKeyed = { visible: true };
    Object.assign(symbolKeyed, { [Symbol("hidden")]: true });
    expect(() => canonicalizeJson(symbolKeyed)).toThrow(
      /Symbol-keyed properties/,
    );
  });
});

describe("SHA-256 digests", () => {
  const abcDigest =
    "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  it("hashes bytes using the exact prefixed lowercase format", () => {
    expect(sha256Bytes("abc")).toBe(abcDigest);
    expect(isSha256Digest(abcDigest)).toBe(true);
    expect(verifySha256Bytes("abc", abcDigest)).toBe(true);
  });

  it("hashes canonical values independent of object insertion order", () => {
    const first = sha256Canonical({ beta: 2, alpha: 1 });
    const second = sha256Canonical({ alpha: 1, beta: 2 });
    expect(first).toBe(second);
    expect(verifySha256Canonical({ beta: 2, alpha: 1 }, first)).toBe(true);
  });

  it("hashes files as a stream", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-digest-"));
    const path = join(directory, "payload.txt");
    await writeFile(path, "abc");
    expect(await sha256File(path)).toBe(abcDigest);
    expect(await verifySha256File(path, abcDigest)).toBe(true);
  });

  it.each([
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "sha256:ABC",
    "sha512:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  ])("rejects malformed digest %s", (digest) => {
    expect(() => assertSha256Digest(digest)).toThrow(/exact sha256/);
  });
});

describe("UUIDv5", () => {
  it("matches the RFC 4122 DNS namespace vector", () => {
    expect(uuidV5("www.widgets.com", UUID_NAMESPACE_DNS)).toBe(
      "21f7f8de-8051-5b89-8680-0195ef798b6a",
    );
  });

  it("is deterministic and sets version and variant bits", () => {
    const first = uuidV5("shape-neutral-example", UUID_NAMESPACE_DNS);
    expect(uuidV5("shape-neutral-example", UUID_NAMESPACE_DNS)).toBe(first);
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("rejects malformed namespaces", () => {
    expect(() => uuidV5("name", "not-a-uuid")).toThrow(/RFC 4122 UUID/);
  });
});

describe("privacy boundary", () => {
  it("accepts neutral aliases and recursively inspects arrays and objects", () => {
    expect(
      validateBoundary({
        integrationAlias: "finance-system-dev",
        nested: [{ ownerAlias: "delivery-team" }],
      }),
    ).toEqual({ valid: true, issues: [] });
  });

  it("does not treat opaque digests or UUIDs as account identifiers", () => {
    expect(
      validateBoundary({
        digest:
          "sha256:abc123456789012def0000000000000000000000000000000000000000000000",
        eventId: "21f7f8de-8051-5b89-8680-0195ef798b6a",
      }),
    ).toEqual({ valid: true, issues: [] });
  });

  it.each([
    ["E_ACCOUNT_IDENTIFIER", { value: "000000000000" }],
    ["E_ARN", { value: "arn:aws:service:region:000000000000:thing/example" }],
    ["E_URL_OR_HOSTNAME", { value: "https://example.test/path" }],
    ["E_URL_OR_HOSTNAME", { value: "service.example.com" }],
    ["E_CREDENTIAL", { password: "redacted-value" }],
    ["E_CREDENTIAL", { value: "password=redacted-value" }],
    ["E_CREDENTIAL", { value: `AKIA${"0".repeat(16)}` }],
  ])("rejects %s without returning the offending value", (code, value) => {
    const serializedValue = JSON.stringify(value);
    const result = validateBoundary(value);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(code);
    expect(JSON.stringify(result.issues)).not.toContain(serializedValue);
  });

  it("rejects forbidden keys at any partner-event depth", () => {
    const result = validateBoundary(
      { evidence: [{ traceReference: "local-alias" }] },
      { partnerEvent: true },
    );
    expect(result.issues).toEqual([
      {
        code: "E_FORBIDDEN_PARTNER_EVENT_KEY",
        path: "$.evidence[0].traceReference",
        message: "The key is not allowed in a partner-side event",
      },
    ]);
  });

  it("throws only code and path summaries", () => {
    expect(() => assertBoundary({ password: "never-echo-this" })).toThrow(
      "Privacy boundary validation failed: E_CREDENTIAL at $.password",
    );
    try {
      assertBoundary({ password: "never-echo-this" });
    } catch (error) {
      expect(String(error)).not.toContain("never-echo-this");
    }
  });

  it("rejects credential-like request fields without rejecting ordinary URLs", () => {
    expect(() =>
      assertNoCredentials({
        sourceUri: "https://artifacts.example.org/release/1.0.0",
      }),
    ).not.toThrow();
    expect(() =>
      assertNoCredentials({
        nested: { secretAccessKey: "must-not-be-accepted" },
      }),
    ).toThrow("E_CREDENTIAL at $.nested.secretAccessKey");
  });
});
