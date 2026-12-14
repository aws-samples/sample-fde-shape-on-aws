import { describe, expect, test } from "vitest";
import { withNativeToolCatalogPlacement } from "../../scripts/prepare-p2p-engagement.mjs";

const recipe = {
  recipeId: "recipe.p2p-exception-resolution.extend",
  version: "1.0.0",
  description: "Preserve the customer project.",
  placements: [] as Array<{
    assetRef: string;
    sourcePath: string;
    targetPath: string;
    strategy: string;
    onConflict: string;
  }>,
};

describe("reviewed native activation extension", () => {
  test("uses a distinct recipe identity and the exact selected MCP version", () => {
    const extended = withNativeToolCatalogPlacement(recipe, [
      "mcp.sap-odata-p2p@1.2.3",
    ]);
    expect(extended.recipeId).toBe(
      "recipe.p2p-exception-resolution.extend.native",
    );
    expect(extended.version).toBe("1.0.0");
    expect(extended.placements).toEqual([
      {
        assetRef: "mcp.sap-odata-p2p@1.2.3",
        sourcePath: "registry/tools.json",
        targetPath: "integrations/sap-odata-p2p/registry/tools.json",
        strategy: "COPY",
        onConflict: "STAGE_FOR_REVIEW",
      },
    ]);
    expect(recipe.placements).toEqual([]);
  });

  test("rejects ambiguity and refuses to overwrite an existing placement", () => {
    for (const refs of [
      [],
      ["mcp.sap-odata-p2p@1.0.0", "mcp.sap-odata-p2p@1.1.0"],
    ])
      expect(() => withNativeToolCatalogPlacement(recipe, refs)).toThrow(
        "one exact",
      );
    const extended = withNativeToolCatalogPlacement(recipe, [
      "mcp.sap-odata-p2p@1.0.0",
    ]);
    expect(() =>
      withNativeToolCatalogPlacement(extended, ["mcp.sap-odata-p2p@1.0.0"]),
    ).toThrow("existing native");
  });
});
