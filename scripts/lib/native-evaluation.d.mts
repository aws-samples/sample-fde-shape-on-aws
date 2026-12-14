import type { LiveProofCommandResult } from "../run-p2p-live-proof.mjs";

interface NativeClient {
  send(command: unknown): Promise<Record<string, unknown>>;
}

export function correlateNativeToolArguments(
  records: Record<string, unknown>[],
): {
  spans: Record<string, unknown>[];
  correlations: Record<string, unknown>[];
};

export function evaluateNativeP2PSession(options: {
  region: string;
  profile?: string;
  harnessId: string;
  evaluatorId: string;
  sessionId: string;
  startedAt: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  clients?: {
    control: NativeClient;
    logs: NativeClient;
    data: NativeClient;
    identity: NativeClient;
  };
}): Promise<LiveProofCommandResult>;
