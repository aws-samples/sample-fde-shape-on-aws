import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/** Host-owned scope; MCP requests cannot replace this policy. */
export function createRepositoryAuthorizer(authorizedRoot?: string) {
  const root = authorizedRoot ? resolve(authorizedRoot) : undefined;
  return async (repoRoot: string): Promise<void> => {
    if (root && (await realpath(resolve(repoRoot))) !== (await realpath(root)))
      throw new Error(
        "The repository differs from the host-authorized workspace.",
      );
  };
}

/** Receipt hashes bind data, not consent. Obtain fresh client confirmation. */
export async function confirmMcpOperation(
  server: McpServer,
  label: string,
  preview: unknown,
): Promise<void> {
  const response = await server.server.elicitInput({
    mode: "form",
    message: `${label}\n${JSON.stringify(preview, null, 2)}`,
    requestedSchema: {
      type: "object",
      properties: {
        approve: {
          type: "boolean",
          title: "Approve this exact operation",
          description:
            "Review the scope and proposed effects before approving.",
          default: false,
        },
      },
      required: ["approve"],
    },
  });
  if (response.action !== "accept" || response.content?.approve !== true)
    throw new Error("The operator did not approve this exact operation.");
}
