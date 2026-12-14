export function createP2PAgentCoreProject(options: {
  customerRepository: string;
  projectDirectory: string;
  projectName?: string;
  harnessName?: string;
}): Promise<{
  projectRoot: string;
  projectFormatVersion: number;
  deploymentExecuted: boolean;
}>;
