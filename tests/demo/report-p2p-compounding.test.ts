import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  canonicalizeJson,
  createPartnerEvent,
  sha256Bytes,
  type PartnerEventInput,
} from "../../packages/core/dist/index.js";
import { reportP2PCompounding } from "../../scripts/report-p2p-compounding.mjs";

const previousSource = "evaluation-pack.invoice-exception-v1@1.0.0";
const previousPromotion = "evaluation-pack.invoice-exception-v1@1.1.0";

async function eventDirectory(inputs: PartnerEventInput[]) {
  const directory = await mkdtemp(join(tmpdir(), "shape-compounding-events-"));
  for (const input of inputs) {
    const event = createPartnerEvent(input);
    await writeFile(
      join(directory, `${event.eventId}.json`),
      `${canonicalizeJson(event)}\n`,
    );
  }
  return directory;
}

async function evidenceFile(
  root: string,
  name: string,
  value: Record<string, unknown>,
) {
  const path = join(root, name);
  await writeFile(path, `${canonicalizeJson(value)}\n`);
  return path;
}

function lifecycleInputs(
  assetV1 = previousSource,
  assetV11 = previousPromotion,
): PartnerEventInput[] {
  return [
    {
      eventType: "SHAPE.AssetFetched",
      occurredAt: "2026-09-27T19:55:00Z",
      assetRef: assetV1,
      podAlias: "pod-alpha",
      engagementRef: "eng-demo0001",
      source: "SHAPE_CLI",
    },
    {
      eventType: "SHAPE.AssetActivated",
      occurredAt: "2026-09-27T20:00:00Z",
      assetRef: assetV1,
      podAlias: "pod-alpha",
      engagementRef: "eng-demo0001",
      source: "SHAPE_CLI",
      activationMode: "EXTEND",
    },
    {
      eventType: "SHAPE.AssetProven",
      occurredAt: "2026-09-27T20:05:00Z",
      assetRef: assetV1,
      podAlias: "pod-alpha",
      engagementRef: "eng-demo0001",
      source: "SHAPE_CLI",
      proofResult: "PROVEN",
      attestationRef: sha256Bytes("proof-attestation"),
    },
    {
      eventType: "SHAPE.AssetPromoted",
      occurredAt: "2026-09-27T21:00:00Z",
      assetRef: assetV11,
      podAlias: "pod-alpha",
      engagementRef: "eng-demo0001",
      source: "SHAPE_CLI",
    },
    {
      eventType: "SHAPE.AssetRediscovered",
      occurredAt: "2026-09-27T22:00:00Z",
      assetRef: assetV11,
      podAlias: "pod-beta",
      engagementRef: "eng-demo0002",
      source: "SHAPE_MCP",
    },
    {
      eventType: "SHAPE.AssetFetched",
      occurredAt: "2026-09-27T22:01:00Z",
      assetRef: assetV11,
      podAlias: "pod-beta",
      engagementRef: "eng-demo0002",
      source: "SHAPE_CLI",
    },
    {
      eventType: "SHAPE.AssetActivated",
      occurredAt: "2026-09-27T22:05:00Z",
      assetRef: assetV11,
      podAlias: "pod-beta",
      engagementRef: "eng-demo0002",
      source: "SHAPE_CLI",
      activationMode: "EXTEND",
    },
  ];
}

async function supportingEvidence(
  assetV1 = previousSource,
  assetV11 = previousPromotion,
) {
  const root = await mkdtemp(join(tmpdir(), "shape-compounding-evidence-"));
  return {
    proofAttestation: await evidenceFile(root, "proof.json", {
      schemaVersion: "shape.proof-attestation.v1",
      assetRef: assetV1,
      result: "PROVEN",
      eligibleForPartnerEvidence: true,
    }),
    promotionRegression: await evidenceFile(root, "regression.json", {
      schemaVersion: "shape.p2p-promotion-executability.v1",
      assetRef: assetV11,
      outcome: "PASS",
      observedModelOutput: false,
      modelQualityClaimed: false,
    }),
    publicationSummary: await evidenceFile(root, "publication.json", {
      schemaVersion: "shape.p2p-publication-summary.v1",
      assetRef: assetV11,
      approved: true,
      discoverable: true,
      exactDigestVerified: true,
      executabilityGatePassed: true,
    }),
    secondPodSummary: await evidenceFile(root, "second-pod.json", {
      schemaVersion: "shape.p2p-second-pod-summary.v1",
      proposedAssetRef: assetV11,
      podAlias: "pod-beta",
      engagementRef: "eng-demo0002",
    }),
  };
}

describe("P2P compounding report", () => {
  it.each([
    ["1.0.0", "1.1.0"],
    ["1.0.1", "1.1.1"],
    ["1.0.3", "1.1.3"],
  ])(
    "validates reuse from %s to %s",
    async (sourceVersion, promotedVersion) => {
      const source = `evaluation-pack.invoice-exception-v1@${sourceVersion}`;
      const promoted = `evaluation-pack.invoice-exception-v1@${promotedVersion}`;
      const events = await eventDirectory(lifecycleInputs(source, promoted));
      const evidence = await supportingEvidence(source, promoted);

      const report = await reportP2PCompounding({
        eventDirectories: [events],
        ...evidence,
      });

      expect(report.demonstration).toMatchObject({
        schemaVersion: "shape.p2p-compounding-proof.v1",
        assetId: "evaluation-pack.invoice-exception-v1",
        activationDerivedReuse: true,
        distinctPods: 2,
        distinctEngagements: 2,
        promotedVersion,
        crossPodRediscoveryObserved: true,
        simulatedPodBoundary: true,
        independentlyAuthenticatedPods: false,
        customerIdentifiersIncluded: false,
        rawCustomerEvidenceIncluded: false,
        timelineCompressionClaimed: false,
      });
      expect(Object.keys(report.demonstration.evidenceDigests)).toEqual([
        "proofAttestation",
        "promotionRegression",
        "publicationSummary",
        "secondPodSummary",
      ]);
    },
  );

  it("rejects a lifecycle whose promotion precedes proof", async () => {
    const inputs = lifecycleInputs();
    const proof = inputs.find(
      (event) => event.eventType === "SHAPE.AssetProven",
    );
    if (proof === undefined) throw new Error("Missing proof fixture.");
    proof.occurredAt = "2026-09-27T21:05:00Z";
    const events = await eventDirectory(inputs);
    const evidence = await supportingEvidence();

    await expect(
      reportP2PCompounding({ eventDirectories: [events], ...evidence }),
    ).rejects.toThrow(/causally ordered/);
  });

  it("rejects a missing executable promotion receipt", async () => {
    const events = await eventDirectory(lifecycleInputs());
    const evidence = await supportingEvidence();

    await expect(
      reportP2PCompounding({
        eventDirectories: [events],
        ...evidence,
        promotionRegression: join(
          tmpdir(),
          "shape-missing-promotion-regression.json",
        ),
      }),
    ).rejects.toThrow();
  });

  it("accepts an identical existing report and rejects different evidence", async () => {
    const events = await eventDirectory(lifecycleInputs());
    const evidence = await supportingEvidence();
    const root = await mkdtemp(join(tmpdir(), "shape-compounding-report-"));
    const output = join(root, "report.json");

    const first = await reportP2PCompounding({
      eventDirectories: [events],
      ...evidence,
      output,
    });
    const firstBytes = await readFile(output, "utf8");
    const second = await reportP2PCompounding({
      eventDirectories: [events],
      ...evidence,
      output,
    });

    expect(second).toEqual(first);
    expect(await readFile(output, "utf8")).toBe(firstBytes);
    await writeFile(output, "{}\n");
    await expect(
      reportP2PCompounding({
        eventDirectories: [events],
        ...evidence,
        output,
      }),
    ).rejects.toThrow(/different evidence/);
  });
});
