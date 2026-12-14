import { createHash } from "node:crypto";

const UUID_PATTERN =
  /^(?<a>[0-9a-f]{8})-(?<b>[0-9a-f]{4})-(?<c>[0-9a-f]{4})-(?<d>[0-9a-f]{4})-(?<e>[0-9a-f]{12})$/i;

export const UUID_NAMESPACE_DNS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
export const UUID_NAMESPACE_URL = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";
export const UUID_NAMESPACE_OID = "6ba7b812-9dad-11d1-80b4-00c04fd430c8";
export const UUID_NAMESPACE_X500 = "6ba7b814-9dad-11d1-80b4-00c04fd430c8";

function parseUuid(uuid: string): Buffer {
  const match = UUID_PATTERN.exec(uuid);
  if (!match?.groups) {
    throw new TypeError("UUID namespace must be an RFC 4122 UUID");
  }
  return Buffer.from(
    `${match.groups.a}${match.groups.b}${match.groups.c}${match.groups.d}${match.groups.e}`,
    "hex",
  );
}

function formatUuid(bytes: Uint8Array): string {
  const hex = Buffer.from(bytes).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

/**
 * Creates an RFC 4122 version 5 UUID from a namespace UUID and UTF-8 name.
 */
export function uuidV5(name: string, namespace: string): string {
  const namespaceBytes = parseUuid(namespace);
  const digest = createHash("sha1")
    .update(namespaceBytes)
    .update(Buffer.from(name, "utf8"))
    .digest();

  digest[6] = (digest[6]! & 0x0f) | 0x50;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  return formatUuid(digest.subarray(0, 16));
}
