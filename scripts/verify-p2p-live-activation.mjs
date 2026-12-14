#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { executeVerifiedProof } from "../packages/core/dist/index.js";
import {
  createP2PLiveGateRegistry,
  nativeProofOverlayPaths,
} from "../reference/p2p/live-gates.mjs";

const path = process.argv[2];
if (!path)
  throw new Error(
    "Provide a customer-local JSON file with proof and nativeAdapter options.",
  );
const { proof, nativeAdapter } = JSON.parse(await readFile(path, "utf8"));
const adapter = {
  ...nativeAdapter,
  additionalOverlayPaths: proof.overlayPaths ?? [],
};
const attestation = await executeVerifiedProof(
  {
    ...proof,
    overlayPaths: nativeProofOverlayPaths(
      adapter,
      adapter.additionalOverlayPaths,
    ),
    assessedAt: new Date().toISOString(),
    gates: [{ adapterId: "p2p-live-agentcore", required: true }],
  },
  createP2PLiveGateRegistry(adapter),
);
console.log(
  JSON.stringify(
    {
      schemaVersion: attestation.schemaVersion,
      attestationId: attestation.attestationId,
      result: attestation.result,
      evidenceMode: "LIVE_AWS",
      rawEvidenceIncluded: false,
    },
    null,
    2,
  ),
);
if (attestation.result !== "PROVEN") process.exitCode = 1;
