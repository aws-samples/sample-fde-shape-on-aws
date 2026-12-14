export function readNativeDeployment(
  options: {
    projectRoot: string;
    profile?: string;
    region?: string;
    projectName?: string;
    harnessName?: string;
    gatewayName?: string;
    evaluatorName?: string;
    policyName?: string;
    targetName?: string;
  },
  client?: { send: (command: any) => Promise<any> },
): Promise<{
  resources: Record<string, any>;
  source: "LEGACY_STATE_DIAGNOSTIC" | "LIVE_CLOUDFORMATION_EXPORTS";
}>;
