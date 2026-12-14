import { Transform } from "node:stream";

/**
 * The pinned Python MCP 1.x proxy does not implement server/discover. Reject
 * that well-formed optional probe with the standard "method not found" error.
 * Never claim discovery support. All other messages pass byte-for-byte.
 */
export function createRegistryLegacyStdioBoundary(sendToClient) {
  let pending = Buffer.alloc(0);
  let oversizedLine = false;
  const decoder = new TextDecoder("utf8", { fatal: true });
  function isUnsupportedProbe(line) {
    if (line.length > 1024 * 1024) return undefined;
    let frame;
    try {
      frame = JSON.parse(decoder.decode(line));
    } catch {
      return undefined;
    }
    if (
      !frame ||
      typeof frame !== "object" ||
      Array.isArray(frame) ||
      frame.jsonrpc !== "2.0" ||
      frame.method !== "server/discover" ||
      "result" in frame ||
      "error" in frame ||
      !(
        typeof frame.id === "string" ||
        (typeof frame.id === "number" && Number.isSafeInteger(frame.id))
      ) ||
      ("params" in frame &&
        (!frame.params ||
          typeof frame.params !== "object" ||
          Array.isArray(frame.params)))
    )
      return undefined;
    return frame;
  }
  return new Transform({
    transform(chunk, encoding, callback) {
      let remaining = chunk;
      if (oversizedLine) {
        const newline = remaining.indexOf(10);
        if (newline === -1) {
          callback(null, remaining);
          return;
        }
        this.push(remaining.subarray(0, newline + 1));
        remaining = remaining.subarray(newline + 1);
        oversizedLine = false;
      }
      pending = Buffer.concat([pending, remaining]);
      let newline;
      while ((newline = pending.indexOf(10)) !== -1) {
        const line = pending.subarray(0, newline + 1);
        pending = pending.subarray(newline + 1);
        const probe = isUnsupportedProbe(line);
        if (probe)
          sendToClient(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: probe.id,
              error: { code: -32601, message: "Method not found" },
            })}\n`,
          );
        else this.push(line);
      }
      if (pending.length > 1024 * 1024) {
        this.push(pending);
        pending = Buffer.alloc(0);
        oversizedLine = true;
      }
      callback();
    },
    flush(callback) {
      if (pending.length) this.push(pending);
      callback();
    },
  });
}
