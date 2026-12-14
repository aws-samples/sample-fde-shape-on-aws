import { detectManifestModifications } from "../manifest/index.js";
import { ShapeError } from "../errors.js";
import type { UpstreamReport, UpstreamState } from "../types/index.js";

const ASSET_REF = /^(?<name>.+)@(?<version>\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

export interface CurrentAssetVersion {
  name: string;
  version: string;
  status: "CURRENT" | "DEPRECATED" | "QUARANTINED";
  reason?: string;
}

export interface CheckUpstreamOptions {
  repoRoot: string;
  currentAssets: CurrentAssetVersion[];
}

function versionParts(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : [0, 0, 0];
}

function newer(left: string, right: string): boolean {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] === b[index]) continue;
    return a[index]! > b[index]!;
  }
  return false;
}

export async function checkUpstream(
  options: CheckUpstreamOptions,
): Promise<UpstreamReport> {
  const manifestEntries = await detectManifestModifications(options.repoRoot);
  const currentByName = new Map(
    options.currentAssets.map((asset) => [asset.name, asset]),
  );
  const entries: UpstreamReport["entries"] = [];

  for (const entry of manifestEntries) {
    if (entry.targetPaths.length === 0)
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "An upstream manifest entry must identify activated paths.",
      );
    const parsed = ASSET_REF.exec(entry.assetRef)?.groups;
    const current = parsed ? currentByName.get(parsed.name!) : undefined;
    let state: UpstreamState;
    let reason: string | undefined;
    if (entry.state === "CUSTOMER_MODIFIED") {
      state = "CUSTOMER_MODIFIED";
    } else if (!parsed || !current) {
      state = "UNRESOLVABLE";
      reason = "No current catalog fact was supplied for this asset.";
    } else if (
      current.status === "DEPRECATED" ||
      current.status === "QUARANTINED"
    ) {
      state = "DEPRECATED";
      reason =
        current.reason ??
        (current.status === "QUARANTINED"
          ? "The reusable asset is quarantined."
          : "The reusable asset is deprecated.");
    } else if (newer(current.version, parsed.version!)) {
      state = "SUPERSEDED";
    } else {
      state = "CURRENT";
    }
    entries.push({
      assetRef: entry.assetRef,
      targetPath: entry.targetPaths[0]!,
      state,
      ...(current ? { currentVersion: current.version } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  return {
    schemaVersion: "shape.upstream-report.v1",
    entries: entries.sort(
      (left, right) =>
        left.assetRef.localeCompare(right.assetRef) ||
        left.targetPath.localeCompare(right.targetPath),
    ),
  };
}
