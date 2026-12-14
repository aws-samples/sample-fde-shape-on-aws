export interface PatchExportedP2PStrandsRuntimeOptions {
  projectRoot: string;
  agentName?: string;
}

export interface PatchExportedP2PStrandsRuntimeResult {
  mainPath: string;
  changed: boolean;
}

export function patchExportedP2PStrandsRuntime(
  options: PatchExportedP2PStrandsRuntimeOptions,
): Promise<PatchExportedP2PStrandsRuntimeResult>;
