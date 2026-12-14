import type { SelectedAsset, ShapeAsset, ActivationPlan, ActivationRecipe, VerifiedProof, GateRegistry, ApplyResult } from "../../packages/core/dist/index.js";
export interface Catalog { asset: ShapeAsset; blueprint: ShapeAsset; artifactRoot: string; }
export interface Prepared { repoRoot: string; selectedAssets: SelectedAsset[]; recipe: ActivationRecipe; plan: ActivationPlan; assetRef: string; }
export function createDocumentCatalog(root: string, version?: string): Promise<Catalog>;
export function prepareDocumentEngagement(repoRoot: string, catalog: Catalog): Promise<Prepared>;
export function activateDocumentEngagement(prepared: Prepared): Promise<ApplyResult>;
export function documentGateRegistry(): GateRegistry;
export function proveDocumentEngagement(prepared: Prepared, options: { runId: string; engagementRef: string; podAlias?: string; adaptationRef?: string }): Promise<VerifiedProof>;
