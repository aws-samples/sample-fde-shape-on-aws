export interface MaterializeP2PAgentCoreOptions {
  customerRepository: string;
  projectDirectory: string;
  modelId?: string;
  projectName?: string;
  harnessName?: string;
  gatewayName?: string;
  evaluatorName?: string;
  policyName?: string;
  targetName?: string;
}

export const DEFAULT_MODEL_ID: string;

export function materializeP2PAgentCoreProject(
  options: MaterializeP2PAgentCoreOptions,
): Promise<{
  projectRoot: string;
  config: Record<string, unknown>;
  evidence: Record<string, unknown>;
}>;
