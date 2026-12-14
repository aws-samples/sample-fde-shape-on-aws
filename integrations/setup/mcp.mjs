import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { GateRegistry } from "../../packages/core/dist/index.js";
import { createShapeMcpServer } from "../../packages/mcp-server/dist/index.js";
import { loadConnection } from "./config.mjs";
import { connectionAdapter } from "../aws/configured-connection.mjs";
import { boundContributions, contributionPreview } from "./contributions.mjs";

if (!process.env.SHAPE_WORKFLOW_CONFIG)
  throw new Error(
    "Start SHAPE using the MCP block printed by shape configure.",
  );
const config = await loadConnection(process.env.SHAPE_WORKFLOW_CONFIG);
const adapter = await connectionAdapter(config);
let gateRegistry;
if (process.env.SHAPE_GATE_ADAPTER_MODULE) {
  const installed = await import(
    pathToFileURL(resolve(process.env.SHAPE_GATE_ADAPTER_MODULE)).href
  );
  if (!(installed.gateRegistry instanceof GateRegistry))
    throw new Error(
      "The explicitly installed gate adapter must export gateRegistry.",
    );
  gateRegistry = installed.gateRegistry;
}
const server = createShapeMcpServer({
  ...adapter,
  ...(gateRegistry ? { gateRegistry } : {}),
});
server.registerResource(
  "configured-partner-contributions",
  "shape://connection/contributions",
  {
    title: "Configured SHAPE connection and exact contribution previews",
    description:
      "Read the operator-bound capabilities and exact local portfolio package previews before existing contribution workflows. These are not customer disclosure permission or curator content inspection.",
    mimeType: "application/json",
  },
  async () => {
    const packages =
      config.mode === "partner" &&
      (config.portfolioPath || config.starterPortfolio)
        ? await boundContributions(config)
        : [];
    return {
      contents: [
        {
          uri: "shape://connection/contributions",
          mimeType: "application/json",
          text: JSON.stringify(
            {
              mode: config.mode,
              capabilities: config.capabilities,
              portfolioBound: Boolean(
                config.portfolioPath || config.starterPortfolio,
              ),
              packages: packages.map((asset) => ({
                assetRef: asset.assetRef,
                packageDigest: asset.digest,
                submitPreview: config.capabilities.includes("submit")
                  ? contributionPreview(config, asset, "submit-contribution")
                  : null,
                reviewPreview: config.capabilities.includes("curate")
                  ? contributionPreview(config, asset, "review-contribution")
                  : null,
                approvalPreviewTemplate: config.capabilities.includes("curate")
                  ? contributionPreview(
                      config,
                      asset,
                      "approve-contribution",
                      "REPLACE_WITH_YOUR_CONTENT_REVIEW_REASON",
                    )
                  : null,
              })),
              instruction:
                "Use the existing SHAPE contribution workflows with an exact returned packageDigest and preview. Submission and approval still require genuine human form elicitation. Registry owns actual state.",
            },
            null,
            2,
          ),
        },
      ],
    };
  },
);
await server.connect(new StdioServerTransport());
