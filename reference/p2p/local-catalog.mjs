import { readFile, writeFile } from "node:fs/promises";
import {
  assetRef,
  buildArtifactBundle,
  canonicalizeJson,
  sha256Canonical,
  validateAssetSemantics,
} from "../../packages/core/dist/index.js";

/** Deliberately local reference adapter, not an AWS Registry authorization receipt. */
export async function discoverLocalCatalog(catalog, query = "invoice") {
  const candidates = [];
  for (const selected of catalog.selectedAssets) {
    const asset = selected.asset;
    validateAssetSemantics(asset);
    if (asset.publicationState !== "PUBLISHED") continue;
    const searchable =
      `${asset.displayName} ${asset.description} ${asset.applicability.businessTasks.join(" ")}`.toLowerCase();
    if (!searchable.includes(query.toLowerCase())) continue;
    if (
      (await buildArtifactBundle(selected.artifactRoot)).digest !==
      asset.source.digest
    )
      throw new Error(
        "Local catalog discovery found altered immutable source.",
      );
    candidates.push({
      assetRef: assetRef(asset),
      sourceDigest: asset.source.digest,
      owner: asset.owner,
      license: asset.source.license,
      description: asset.description,
      prerequisites: asset.applicability.prerequisites,
      compatibleTargets: asset.applicability.compatibleTargets,
      knownLimitations: asset.proof.knownLimitations,
      decisionDependencies: asset.dependencies.filter((ref) =>
        ref.startsWith("decision-record."),
      ),
    });
  }
  if (!candidates.length)
    throw new Error("No approved local reference assets matched.");
  const body = {
    schemaVersion: "shape.local-catalog-discovery.v1",
    scope: "LOCAL_REFERENCE_CATALOG",
    query,
    candidates,
  };
  return { ...body, discoveryDigest: sha256Canonical(body) };
}

export async function publishReviewedLocalCatalog(path, candidateRecord) {
  if (
    candidateRecord.review.reproduction !== "SYNTHETIC" ||
    candidateRecord.review.customerContentIncluded !== false ||
    candidateRecord.review.license !== "MIT-0" ||
    !candidateRecord.review.decisionRefs.length
  )
    throw new Error(
      "The local reference publication requires synthetic provenance, disclosure review and paired decision references.",
    );
  const discovery = await discoverLocalCatalog(candidateRecord.catalog);
  for (const candidate of discovery.candidates)
    if (
      candidate.decisionDependencies.some(
        (ref) => !candidateRecord.review.decisionRefs.includes(ref),
      )
    )
      throw new Error(
        "The selected evaluation's exact rationale dependency was not reviewed.",
      );
  const publication = {
    schemaVersion: "shape.local-catalog-publication.v1",
    scope: "LOCAL_REFERENCE_CATALOG",
    candidateId: candidateRecord.candidate.candidateId,
    discovery,
    approvedVersions: discovery.candidates.map((entry) => entry.assetRef),
    customerContentIncluded: false,
    awsRegistryPublicationClaimed: false,
  };
  const bytes = canonicalizeJson(publication);
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 }).catch(
    async (error) => {
      if (error.code !== "EEXIST" || (await readFile(path, "utf8")) !== bytes)
        throw error;
    },
  );
  return publication;
}
