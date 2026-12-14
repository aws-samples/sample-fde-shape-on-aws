export function bindP2PAgentCoreGateway(input: {
  projectRoot: string;
  gatewayArn: string;
  evidencePath?: string;
  projectName?: string;
  harnessName?: string;
  gatewayName?: string;
  policyName?: string;
  targetName?: string;
}): Promise<{
  config: Record<string, any>;
  evidence: Record<string, any>;
}>;
