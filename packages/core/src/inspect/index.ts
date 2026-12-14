import { existsSync, globSync, lstatSync, readFileSync } from "node:fs";
import { extname, relative } from "node:path";

import { ShapeError } from "../errors.js";
import {
  normalizeRelativePath,
  resolveInsideWithoutSymlinksSync,
} from "../paths.js";
import { assertBoundary } from "../privacy/index.js";
import type { Confidence, CustomerBaseline } from "../types/index.js";

const COMPLETENESS_DISCLAIMER =
  "This baseline is scoped to the authorized paths and current use case. It does not claim complete discovery of the customer estate.";

export interface CustomerDeclarations {
  repositoryLayout?: CustomerBaseline["repository"]["layout"];
  primaryLanguages?: string[];
  infrastructure?: CustomerBaseline["infrastructure"];
  deliveryPipelines?: CustomerBaseline["deliveryPipelines"];
  agentPlatforms?: CustomerBaseline["agentPlatforms"];
  networkZones?: CustomerBaseline["networkZones"];
  identityPatterns?: CustomerBaseline["identityPatterns"];
  observability?: CustomerBaseline["observability"];
  customerCatalogs?: CustomerBaseline["customerCatalogs"];
  integrationEndpoints?: CustomerBaseline["integrationEndpoints"];
  customerRules?: CustomerBaseline["customerRules"];
}

export interface InspectCustomerOptions {
  repoRoot: string;
  allowlist: string[];
  confirmedByAlias: string;
  useCaseAlias: string;
  declared?: CustomerDeclarations;
}

function detectPrimaryLanguages(paths: string[]): string[] {
  const counts = new Map<string, number>();
  const languageByExtension: Record<string, string> = {
    ".go": "go",
    ".java": "java",
    ".js": "javascript",
    ".kt": "kotlin",
    ".py": "python",
    ".rs": "rust",
    ".ts": "typescript",
  };
  for (const path of paths) {
    const language = languageByExtension[extname(path).toLowerCase()];
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(
      ([leftName, leftCount], [rightName, rightCount]) =>
        rightCount - leftCount || leftName.localeCompare(rightName),
    )
    .map(([language]) => language);
}

function detectRepositoryLayout(
  paths: string[],
): CustomerBaseline["repository"]["layout"] {
  if (paths.some((path) => /^(packages|apps|services)\//.test(path))) {
    return "MONOREPO";
  }
  return paths.length > 0 ? "SINGLE_PROJECT" : "UNKNOWN";
}

function readAuthorizedFiles(
  repoRoot: string,
  allowlist: string[],
): Map<string, string> {
  resolveInsideWithoutSymlinksSync(repoRoot, ".");
  const files = new Map<string, string>();
  for (const pattern of [...new Set(allowlist)].sort()) {
    const matches = globSync(pattern, { cwd: repoRoot, withFileTypes: false });
    for (const match of matches.sort()) {
      const normalized = normalizeRelativePath(match);
      const absolute = resolveInsideWithoutSymlinksSync(repoRoot, normalized);
      if (!existsSync(absolute) || !lstatSync(absolute).isFile()) continue;
      if (lstatSync(absolute).isSymbolicLink()) {
        throw new ShapeError(
          "E_INVALID_PATH",
          "Inspection does not follow symbolic links.",
          { path: normalized },
        );
      }
      files.set(normalized, readFileSync(absolute, "utf8"));
    }
  }
  return files;
}

function detectInfrastructure(
  files: Map<string, string>,
): CustomerBaseline["infrastructure"] {
  const result: CustomerBaseline["infrastructure"] = [];
  if ([...files.keys()].some((path) => path.endsWith(".tf"))) {
    result.push({
      alias: "primary-iac",
      system: "TERRAFORM",
      confidence: "OBSERVED",
    });
  }
  if (
    files.has("cdk.json") ||
    [...files.values()].some((body) => body.includes("aws-cdk-lib"))
  ) {
    result.push({
      alias: "primary-iac",
      system: "CDK",
      confidence: "OBSERVED",
    });
  }
  if (
    [...files.keys()].some(
      (path) =>
        path.endsWith(".template.yaml") || path.endsWith(".template.json"),
    )
  ) {
    result.push({
      alias: "primary-iac",
      system: "CLOUDFORMATION",
      confidence: "OBSERVED",
    });
  }
  return result.slice(0, 1);
}

function detectDeliveryPipelines(
  files: Map<string, string>,
): CustomerBaseline["deliveryPipelines"] {
  const paths = [...files.keys()];
  if (paths.some((path) => path.startsWith(".github/workflows/"))) {
    return [
      {
        alias: "primary-pipeline",
        system: "github-actions",
        requiredGateAliases: [],
        confidence: "OBSERVED",
      },
    ];
  }
  if (paths.some((path) => /^buildspec.*\.ya?ml$/.test(path))) {
    return [
      {
        alias: "primary-pipeline",
        system: "codebuild",
        requiredGateAliases: [],
        confidence: "OBSERVED",
      },
    ];
  }
  if (paths.includes("Jenkinsfile")) {
    return [
      {
        alias: "primary-pipeline",
        system: "jenkins",
        requiredGateAliases: [],
        confidence: "OBSERVED",
      },
    ];
  }
  return [];
}

function detectAgentPlatforms(
  files: Map<string, string>,
): CustomerBaseline["agentPlatforms"] {
  if (
    files.has("agentcore/agentcore.json") ||
    [...files.values()].some(
      (body) =>
        body.includes("bedrock-agentcore") ||
        body.includes("@aws/agentcore") ||
        body.includes("aws-bedrockagentcore"),
    )
  ) {
    return [
      {
        alias: "primary-runtime",
        type: "AGENTCORE",
        confidence: "OBSERVED",
      },
    ];
  }
  return [];
}

function detectNetworkZones(
  files: Map<string, string>,
): CustomerBaseline["networkZones"] {
  const bodies = [...files.values()];
  if (
    bodies.some(
      (body) =>
        /\b(?:ec2\.)?Vpc\b/.test(body) ||
        /\bAWS::EC2::VPC\b/.test(body) ||
        /\bresource\s+"aws_vpc"/.test(body),
    )
  ) {
    return [
      {
        alias: "primary-network",
        access: "UNKNOWN",
        confidence: "OBSERVED",
      },
    ];
  }
  return [];
}

function detectIdentityPatterns(
  files: Map<string, string>,
): CustomerBaseline["identityPatterns"] {
  const bodies = [...files.values()];
  if (
    bodies.some(
      (body) =>
        /\b(?:iam\.)?Role\b/.test(body) ||
        /\bAWS::IAM::Role\b/.test(body) ||
        /\bresource\s+"aws_iam_role"/.test(body),
    )
  ) {
    return [
      {
        alias: "service-workload",
        pattern: "SERVICE_IDENTITY",
        confidence: "OBSERVED",
      },
    ];
  }
  return [];
}

function detectObservability(
  files: Map<string, string>,
): CustomerBaseline["observability"] {
  const bodies = [...files.values()];
  const observations: CustomerBaseline["observability"] = [];
  if (
    bodies.some(
      (body) =>
        /\bcloudwatch\b/i.test(body) ||
        /\bLogGroup\b/.test(body) ||
        /\bAWS::Logs::LogGroup\b/.test(body),
    )
  ) {
    observations.push({
      alias: "runtime-telemetry",
      system: "CLOUDWATCH",
      confidence: "OBSERVED",
    });
  }
  if (
    bodies.some(
      (body) =>
        /\bopentelemetry\b/i.test(body) ||
        /\botel\b/i.test(body) ||
        /\benableOtel\b/.test(body) ||
        /\bADOT\b/.test(body),
    )
  ) {
    observations.push({
      alias: "distributed-tracing",
      system: "OPENTELEMETRY",
      confidence: "OBSERVED",
    });
  }
  return observations;
}

function mergeByAlias<T extends { alias: string }>(
  observed: T[],
  declared: T[] | undefined,
): T[] {
  const merged = new Map(observed.map((entry) => [entry.alias, entry]));
  for (const entry of declared ?? []) merged.set(entry.alias, entry);
  return [...merged.values()].sort((left, right) =>
    left.alias.localeCompare(right.alias),
  );
}

function aliasFor(path: string): string {
  const alias = path
    .toLowerCase()
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return alias.length >= 3 ? alias : `asset-${alias || "item"}`;
}

function inferExistingAssets(
  paths: string[],
): CustomerBaseline["existingAssets"] {
  const kindFor = (
    path: string,
  ): CustomerBaseline["existingAssets"][number]["kind"] | undefined => {
    if (path.startsWith("agents/") || path.startsWith("agent/")) return "AGENT";
    if (path.startsWith("evaluations/")) return "EVALUATION";
    if (path.startsWith("gateways/")) return "GATEWAY";
    if (path.startsWith("mcp/")) return "MCP";
    if (path.startsWith("policies/")) return "POLICY";
    if (path.startsWith("skills/")) return "SKILL";
    if (
      path === "agentcore/agentcore.json" ||
      path === "agentcore/aws-targets.json"
    ) {
      return "PROJECT";
    }
    return undefined;
  };
  return paths.flatMap((path) => {
    const kind = kindFor(path);
    return kind
      ? [
          {
            alias: aliasFor(path),
            kind,
            path,
            confidence: "OBSERVED" as const,
          },
        ]
      : [];
  });
}

export function inspectCustomer(
  options: InspectCustomerOptions,
): CustomerBaseline {
  if (options.allowlist.length === 0) {
    throw new ShapeError(
      "E_INVALID_PATH",
      "Inspection requires at least one authorized repository path.",
    );
  }

  const files = readAuthorizedFiles(options.repoRoot, options.allowlist);
  const paths = [...files.keys()].sort();
  const declared = options.declared ?? {};
  if (paths.length === 0) {
    throw new ShapeError(
      "E_INVALID_PATH",
      "The authorized inspection scope did not resolve to any files.",
    );
  }

  const baseline: CustomerBaseline = {
    schemaVersion: "shape.customer-baseline.v1",
    scope: {
      useCaseAlias: options.useCaseAlias,
      repositoryPaths: paths,
    },
    confirmedByAlias: options.confirmedByAlias,
    completenessDisclaimer: COMPLETENESS_DISCLAIMER,
    repository: {
      layout: declared.repositoryLayout ?? detectRepositoryLayout(paths),
      primaryLanguages:
        declared.primaryLanguages ?? detectPrimaryLanguages(paths),
      confidence: declared.repositoryLayout ? "DECLARED" : "OBSERVED",
    },
    infrastructure: declared.infrastructure ?? detectInfrastructure(files),
    deliveryPipelines:
      declared.deliveryPipelines ?? detectDeliveryPipelines(files),
    agentPlatforms: declared.agentPlatforms ?? detectAgentPlatforms(files),
    networkZones: mergeByAlias(
      detectNetworkZones(files),
      declared.networkZones,
    ),
    identityPatterns: mergeByAlias(
      detectIdentityPatterns(files),
      declared.identityPatterns,
    ),
    observability: mergeByAlias(
      detectObservability(files),
      declared.observability,
    ),
    existingAssets: inferExistingAssets(paths),
    customerCatalogs: [...(declared.customerCatalogs ?? [])].sort(
      (left, right) => left.alias.localeCompare(right.alias),
    ),
    integrationEndpoints: declared.integrationEndpoints ?? [],
    customerRules: declared.customerRules ?? [],
  };
  assertBoundary(baseline);
  return baseline;
}
