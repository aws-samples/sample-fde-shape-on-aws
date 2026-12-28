import type { ShapeAsset } from "../../packages/core/dist/index.js";

export interface ReplayCatalog {
  selectedAssets: Array<{
    asset: ShapeAsset;
    artifactRoot: string;
    explicitlySelected: true;
  }>;
  asset: ShapeAsset;
  artifactRoot: string;
}

export function createReplayCatalog(
  root: string,
  version?: "1.0.0" | "1.1.0" | "1.0.1" | "1.1.1" | "1.0.3" | "1.1.3",
): Promise<ReplayCatalog>;
