import { Buffer } from "node:buffer";
import { constants } from "node:fs";
import {
  mkdir,
  readFile,
  opendir,
  open,
  lstat,
  writeFile,
} from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";

import type {
  AgentSkillsDefinitionDescriptor,
  McpServerDescriptor,
} from "@aws-sdk/client-agent-registry-control";

import { assetRef, validateAssetSemantics } from "../asset/index.js";
import { canonicalizeJson } from "../canonical/index.js";
import { sha256Bytes, type Sha256Digest } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { loadShapeSchemas } from "../schema/index.js";
import { assertBoundary, assertNoCredentials } from "../privacy/index.js";
import type { JsonValue, ShapeAsset } from "../types/index.js";
import type { NativeDescriptorInput } from "../registry/serialization.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import {
  artifactResourceLimits,
  assertArtifactLimit,
  type ArtifactResourceLimits,
} from "../limits.js";

export interface ShapeAssetTemplate extends Omit<ShapeAsset, "source"> {
  source: Pick<ShapeAsset["source"], "license" | "provenance">;
}

export interface PortfolioNativeDescriptor {
  readonly definitionPath: string;
  readonly dataSchemaVersion: string;
  readonly supplementalPath: string;
  readonly supplementalSchemaVersion: string;
}

export interface PortfolioEntry {
  readonly directory: string;
  readonly templatePath: string;
  readonly nativeDescriptor?:
    | PortfolioNativeDescriptor
    | Pick<PortfolioNativeDescriptor, "definitionPath" | "dataSchemaVersion">;
}

export interface PortfolioDefinition {
  readonly schemaVersion: "shape.portfolio.v1";
  readonly portfolioId: string;
  readonly assets: readonly PortfolioEntry[];
}

export interface ArtifactBundleFile {
  readonly path: string;
  readonly sha256: Sha256Digest;
  readonly contentBase64: string;
}

export interface ArtifactBundle {
  readonly schemaVersion: "shape.artifact-bundle.v1";
  readonly files: readonly ArtifactBundleFile[];
}

export interface ExtractArtifactBundleResult {
  readonly destination: string;
  readonly files: readonly string[];
}

export interface PreparedPortfolioAsset {
  readonly directory: string;
  readonly template: ShapeAssetTemplate;
  readonly assetRef: string;
  readonly bundle: ArtifactBundle;
  readonly bytes: Uint8Array;
  readonly digest: Sha256Digest;
  readonly nativeDescriptor?: NativeDescriptorInput;
}

export interface BoundArtifactLocation {
  readonly bucket: string;
  readonly key: string;
  readonly versionId: string;
}

function toPortablePath(path: string): string {
  return path.split(sep).join("/");
}

function compareBundlePaths(
  a: ArtifactBundleFile,
  b: ArtifactBundleFile,
): number {
  // Match sorted directory traversal, including "a/..." before "a.txt".
  const left = a.path.split("/");
  const right = b.path.split("/");
  for (let index = 0; index < Math.min(left.length, right.length); index++)
    if (left[index] !== right[index])
      return left[index]! < right[index]! ? -1 : 1;
  return left.length - right.length;
}

function assertRelativePath(path: string, label: string): void {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.split(/[\\/]/).includes("..")
  ) {
    throw new ShapeError(
      "E_BOUNDARY_VIOLATION",
      `${label} must remain inside the portfolio directory.`,
    );
  }
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function* filesUnder(
  directory: string,
  limits: ArtifactResourceLimits,
): AsyncGenerator<string> {
  let entries = 0;
  let files = 0;
  async function* visit(current: string): AsyncGenerator<string> {
    // Iterate directory entries rather than allocating an unbounded readdir
    // array. Empty directories count too, so traversal is bounded.
    for await (const item of await opendir(current)) {
      assertArtifactLimit(++entries, limits.maxEntries, "Artifact entry count");
      const entry = item.name;
      if (
        entry === ".DS_Store" ||
        entry === "__pycache__" ||
        entry.endsWith(".pyc")
      ) {
        continue;
      }
      const absolute = resolve(current, entry);
      const details = await lstat(absolute);
      if (details.isSymbolicLink()) {
        throw new ShapeError(
          "E_BOUNDARY_VIOLATION",
          "Artifact bundles do not follow symbolic links.",
        );
      }
      if (details.isDirectory()) {
        yield* visit(absolute);
      } else if (details.isFile()) {
        assertArtifactLimit(++files, limits.maxFiles, "Bundle file count");
        yield absolute;
      } else
        throw new ShapeError(
          "E_BOUNDARY_VIOLATION",
          "Artifact bundles require regular files and directories.",
        );
    }
  }

  yield* visit(directory);
}

export async function buildArtifactBundle(
  directory: string,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
): Promise<{
  bundle: ArtifactBundle;
  bytes: Uint8Array;
  digest: Sha256Digest;
}> {
  const limits = artifactResourceLimits(configuredLimits);
  const root = resolve(directory);
  const rootDetails = await lstat(root);
  if (!rootDetails.isDirectory() || rootDetails.isSymbolicLink())
    throw new ShapeError(
      "E_BOUNDARY_VIOLATION",
      "Artifact roots must be real directories, not symbolic links.",
    );
  const files: ArtifactBundleFile[] = [];
  let decodedBytes = 0;
  let wireBytes = Buffer.byteLength(
    `${canonicalizeJson({ schemaVersion: "shape.artifact-bundle.v1", files: [] })}\n`,
  );
  for await (const absolute of filesUnder(root, limits)) {
    const path = toPortablePath(relative(root, absolute));
    assertRelativePath(path, "Artifact path");
    const overhead =
      Buffer.byteLength(
        canonicalizeJson({ path, sha256: sha256Bytes(""), contentBase64: "" }),
      ) + (files.length ? 1 : 0);
    const checkSize = (size: number) => {
      assertArtifactLimit(
        decodedBytes + size,
        limits.maxBundleBytes,
        "Decoded bundle bytes",
      );
      assertArtifactLimit(
        wireBytes + overhead + 4 * Math.ceil(size / 3),
        limits.maxArtifactBytes,
        "Serialized bundle bytes",
      );
    };
    await resolveInsideWithoutSymlinks(root, path);
    const handle = await open(
      absolute,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let content: Buffer;
    try {
      const details = await handle.stat();
      if (!details.isFile())
        throw new ShapeError(
          "E_BOUNDARY_VIOLATION",
          "Artifact files must be regular files.",
        );
      checkSize(details.size);
      const chunks: Buffer[] = [];
      let size = 0;
      while (true) {
        const chunk = Buffer.alloc(64 * 1024);
        const { bytesRead } = await handle.read(chunk);
        if (bytesRead === 0) break;
        size += bytesRead;
        // Recheck actual reads: stat alone cannot bound a file that grows.
        checkSize(size);
        chunks.push(chunk.subarray(0, bytesRead));
      }
      content = Buffer.concat(chunks, size);
    } finally {
      await handle.close();
    }
    decodedBytes += content.length;
    wireBytes += overhead + 4 * Math.ceil(content.length / 3);
    files.push({
      path,
      sha256: sha256Bytes(content),
      contentBase64: content.toString("base64"),
    });
  }
  if (files.length === 0) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "A reusable asset artifact cannot be empty.",
    );
  }

  const bundle: ArtifactBundle = {
    schemaVersion: "shape.artifact-bundle.v1",
    // Preserve the original deterministic bundle format and digests.
    files: files.sort(compareBundlePaths),
  };
  const bytes = Buffer.from(`${canonicalizeJson(bundle)}\n`, "utf8");
  assertArtifactLimit(
    bytes.length,
    limits.maxArtifactBytes,
    "Serialized bundle bytes",
  );
  return { bundle, bytes, digest: sha256Bytes(bytes) };
}

export async function extractArtifactBundle(
  bundle: ArtifactBundle,
  destination: string,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
): Promise<ExtractArtifactBundleResult> {
  const limits = artifactResourceLimits(configuredLimits);
  if (
    bundle.schemaVersion !== "shape.artifact-bundle.v1" ||
    !Array.isArray(bundle.files) ||
    bundle.files.length === 0
  ) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Artifact bundle must contain at least one file.",
    );
  }
  assertArtifactLimit(
    bundle.files.length,
    limits.maxFiles,
    "Bundle file count",
  );

  const root = resolve(destination);
  const seen = new Set<string>();
  const verified: Array<{ path: string; content: Buffer }> = [];
  let decodedBytes = 0;
  for (const entry of bundle.files) {
    assertRelativePath(entry.path, "Artifact path");
    const portablePath = toPortablePath(entry.path);
    if (portablePath !== entry.path || seen.has(portablePath)) {
      throw new ShapeError(
        "E_BOUNDARY_VIOLATION",
        "Artifact bundle paths must be unique portable relative paths.",
      );
    }
    seen.add(portablePath);
    if (!resolve(root, portablePath).startsWith(`${root}${sep}`))
      throw new ShapeError(
        "E_BOUNDARY_VIOLATION",
        "Artifact bundle path escapes the extraction destination.",
      );

    // Check decoded size before allocating the base64 buffer.
    const padding = entry.contentBase64.endsWith("==")
      ? 2
      : entry.contentBase64.endsWith("=")
        ? 1
        : 0;
    decodedBytes += Math.max(
      0,
      Math.floor(entry.contentBase64.length / 4) * 3 - padding,
    );
    assertArtifactLimit(
      decodedBytes,
      limits.maxBundleBytes,
      "Decoded bundle bytes",
    );
    const content = Buffer.from(entry.contentBase64, "base64");
    if (
      content.toString("base64") !== entry.contentBase64 ||
      sha256Bytes(content) !== entry.sha256
    ) {
      throw new ShapeError(
        "E_DIGEST_MISMATCH",
        "Artifact bundle file bytes do not match the declared digest.",
        { path: portablePath },
      );
    }
    verified.push({ path: portablePath, content });
  }

  // The caller selects the root. Reject a linked root and every linked entry
  // parent, including later entries, before creating any bundle file.
  const rootDetails = await lstat(root).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (rootDetails) await resolveInsideWithoutSymlinks(root, ".");
  else {
    // A missing root must not be created through a linked existing ancestor.
    let ancestor = dirname(root);
    while (true) {
      const details = await lstat(ancestor).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        },
      );
      if (details) {
        if (details.isSymbolicLink() || !details.isDirectory())
          throw new ShapeError(
            "E_INVALID_PATH",
            "Extraction roots must not be created through symbolic links.",
          );
        break;
      }
      ancestor = dirname(ancestor);
    }
    await mkdir(root, { recursive: true });
  }
  for (const entry of verified) {
    const target = await resolveInsideWithoutSymlinks(root, entry.path, {
      allowMissing: true,
    });
    const existing = await lstat(target).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (existing)
      throw new ShapeError(
        "E_CONFLICT",
        "Artifact extraction never overwrites an existing file.",
        { path: entry.path },
      );
  }

  for (const entry of verified.sort((left, right) =>
    left.path.localeCompare(right.path),
  )) {
    const target = resolve(root, entry.path);
    if (!target.startsWith(`${root}${sep}`)) {
      throw new ShapeError(
        "E_BOUNDARY_VIOLATION",
        "Artifact bundle path escapes the extraction destination.",
      );
    }
    await mkdir(resolve(target, ".."), { recursive: true });
    await resolveInsideWithoutSymlinks(root, entry.path, {
      allowMissing: true,
    });
    try {
      await writeFile(target, entry.content, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new ShapeError(
          "E_CONFLICT",
          "Artifact extraction never overwrites an existing file.",
          { path: entry.path },
        );
      }
      throw error;
    }
  }

  return {
    destination: root,
    files: verified.map((entry) => entry.path),
  };
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ShapeError("E_SCHEMA_INVALID", `${label} must be a string.`);
  }
  return value;
}

function nativeDescriptor(
  template: ShapeAssetTemplate,
  definition: JsonValue,
  supplemental: string | JsonValue,
  configuration: PortfolioNativeDescriptor,
): NativeDescriptorInput {
  const data = canonicalizeJson(definition);
  const dataSchemaVersion = requireString(
    configuration.dataSchemaVersion,
    "Native descriptor schema version",
  );
  const supplementalSchemaVersion = requireString(
    configuration.supplementalSchemaVersion,
    "Supplemental descriptor schema version",
  );
  if (template.recordType === "SKILL") {
    const descriptor: AgentSkillsDefinitionDescriptor = {
      data,
      dataSchemaVersion,
      additionalData: {
        skillMd: {
          data:
            typeof supplemental === "string"
              ? supplemental
              : canonicalizeJson(supplemental),
          dataSchemaVersion: supplementalSchemaVersion,
        },
      },
    };
    return { recordType: "SKILL", descriptor };
  }
  if (template.recordType === "MCP") {
    const descriptor: McpServerDescriptor = {
      data,
      dataSchemaVersion,
      additionalData: {
        tools: {
          data:
            typeof supplemental === "string"
              ? supplemental
              : canonicalizeJson(supplemental),
          dataSchemaVersion: supplementalSchemaVersion,
        },
      },
    };
    return { recordType: "MCP", descriptor };
  }
  throw new ShapeError(
    "E_SCHEMA_INVALID",
    "Only SKILL and MCP portfolio entries use native descriptor files.",
  );
}

export async function preparePortfolio(
  portfolioPath: string,
  configuredLimits: Partial<ArtifactResourceLimits> = {},
): Promise<readonly PreparedPortfolioAsset[]> {
  const absolutePortfolio = resolve(portfolioPath);
  const portfolioRoot = resolve(absolutePortfolio, "..");
  const definition = await readJson<PortfolioDefinition>(absolutePortfolio);
  if (
    definition.schemaVersion !== "shape.portfolio.v1" ||
    !Array.isArray(definition.assets) ||
    definition.assets.length === 0
  ) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "Portfolio definition must contain at least one asset.",
    );
  }
  requireString(definition.portfolioId, "portfolioId");

  const prepared: PreparedPortfolioAsset[] = [];
  const schemas = await loadShapeSchemas();
  const seenRefs = new Set<string>();
  for (const entry of definition.assets) {
    assertRelativePath(entry.directory, "Asset directory");
    assertRelativePath(entry.templatePath, "Asset template path");
    const directory = await resolveInsideWithoutSymlinks(
      portfolioRoot,
      entry.directory,
    );
    // Parse metadata from the bounded, verified snapshot, not a second
    // unbounded read of files that may have changed during preparation.
    const artifact = await buildArtifactBundle(directory, configuredLimits);
    const snapshotText = (path: string): string => {
      const file = artifact.bundle.files.find((item) => item.path === path);
      if (!file)
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          `Portfolio metadata is missing from the artifact: ${path}.`,
        );
      return Buffer.from(file.contentBase64, "base64").toString("utf8");
    };
    const template = JSON.parse(
      snapshotText(entry.templatePath),
    ) as ShapeAssetTemplate;
    const templateForValidation = {
      ...template,
      source: {
        uri: "s3://shape-template/artifact?versionId=template-version",
        immutableRef: "versionId:template-version",
        digest: `sha256:${"0".repeat(64)}`,
        ...template.source,
      },
    };
    const schemaValidation = schemas.validate(
      "shape.asset.v1",
      templateForValidation,
    );
    if (!schemaValidation.valid) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        `Asset template ${entry.directory} is invalid: ${JSON.stringify(
          schemaValidation.diagnostics,
        )}`,
      );
    }
    const ref = assetRef(template);
    if (seenRefs.has(ref)) {
      throw new ShapeError(
        "E_CONFLICT",
        `Portfolio contains duplicate exact asset reference ${ref}.`,
      );
    }
    seenRefs.add(ref);

    if (
      template.source === null ||
      typeof template.source !== "object" ||
      !template.source.license ||
      !template.source.provenance
    ) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        `Asset template ${ref} must declare license and provenance.`,
      );
    }
    if (template.applicability.compatibleTargets.length === 0) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        `Asset template ${ref} must declare compatibility metadata.`,
      );
    }
    assertBoundary(template);

    let descriptor: NativeDescriptorInput | undefined;
    if (template.recordType === "AGENT") {
      const config = entry.nativeDescriptor;
      if (
        !config ||
        typeof config !== "object" ||
        "supplementalPath" in config ||
        "supplementalSchemaVersion" in config
      )
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          `Agent ${ref} needs a card descriptor without supplemental files.`,
        );
      const path = requireString(config.definitionPath, "Agent card path");
      assertRelativePath(path, "Agent card");
      const rawCard = snapshotText(path);
      let card: JsonValue;
      try {
        card = JSON.parse(rawCard) as JsonValue;
      } catch {
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          `Invalid agent card JSON for ${ref}.`,
        );
      }
      if (
        !card ||
        typeof card !== "object" ||
        Array.isArray(card) ||
        !Array.isArray(card.skills)
      )
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          `Expected an A2A agent card with skills for ${ref}.`,
        );
      requireString(card.name, "Agent card name");
      requireString(card.version, "Agent card version");
      assertNoCredentials(card);
      descriptor = {
        recordType: "AGENT",
        descriptor: {
          data: canonicalizeJson(card),
          dataSchemaVersion: requireString(
            config.dataSchemaVersion,
            "Agent card schema version",
          ),
        },
      };
    } else if (
      template.recordType === "SKILL" ||
      template.recordType === "MCP"
    ) {
      if (
        !entry.nativeDescriptor ||
        typeof entry.nativeDescriptor !== "object" ||
        !("supplementalPath" in entry.nativeDescriptor)
      ) {
        throw new ShapeError(
          "E_SCHEMA_INVALID",
          `Native asset ${ref} is missing descriptor paths.`,
        );
      }
      assertRelativePath(
        entry.nativeDescriptor.definitionPath,
        "Native descriptor definition",
      );
      assertRelativePath(
        entry.nativeDescriptor.supplementalPath,
        "Native descriptor supplemental content",
      );
      const definitionPayload = JSON.parse(
        snapshotText(entry.nativeDescriptor.definitionPath),
      ) as JsonValue;
      const supplementalText = snapshotText(
        entry.nativeDescriptor.supplementalPath,
      );
      const supplemental = entry.nativeDescriptor.supplementalPath.endsWith(
        ".json",
      )
        ? (JSON.parse(supplementalText) as JsonValue)
        : supplementalText;
      descriptor = nativeDescriptor(
        template,
        definitionPayload,
        supplemental,
        entry.nativeDescriptor,
      );
    } else if (entry.nativeDescriptor !== undefined) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        `CUSTOM asset ${ref} cannot declare a native descriptor.`,
      );
    }

    prepared.push({
      directory: entry.directory,
      template,
      assetRef: ref,
      bundle: artifact.bundle,
      bytes: artifact.bytes,
      digest: artifact.digest,
      ...(descriptor === undefined ? {} : { nativeDescriptor: descriptor }),
    });
  }
  return prepared;
}

export function bindPortfolioAsset(
  prepared: PreparedPortfolioAsset,
  location: BoundArtifactLocation,
): ShapeAsset {
  for (const [label, value] of Object.entries(location)) {
    requireString(value, label);
  }
  const uri = new URL(
    `s3://${location.bucket}/${location.key
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`,
  );
  uri.searchParams.set("versionId", location.versionId);

  const asset: ShapeAsset = {
    ...prepared.template,
    source: {
      uri: uri.toString(),
      immutableRef: `versionId:${location.versionId}`,
      digest: prepared.digest,
      license: prepared.template.source.license,
      provenance: prepared.template.source.provenance,
    },
  };
  validateAssetSemantics(asset);
  return asset;
}
