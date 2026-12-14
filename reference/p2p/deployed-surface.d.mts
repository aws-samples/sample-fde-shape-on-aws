export function verifyDeployedP2PSurface(options: {
  projectRoot: string; region: string; profile?: string;
  projectName?: string; harnessName?: string; gatewayName?: string; evaluatorName?: string; policyName?: string;
}, client?: { send(command: unknown): Promise<any> }): Promise<Record<string, unknown>>;
