import { z } from "zod";

export const adaptationInputSchema = z
  .object({
    repoRoot: z.string().min(1),
    assetRef: z.string().min(1),
    planId: z.string().min(1),
    rationale: z.string().min(10),
    approvedByAlias: z.string().min(1),
    approvedAt: z.string().datetime(),
    scope: z.enum(["CUSTOMER_LOCAL", "PARTNER_REUSABLE_CANDIDATE"]),
    confirm: z.literal(true),
    resolveStagedConflicts: z.literal(true).optional(),
  })
  .strict();

export const verifiedProofInputSchema = z
  .object({
    repoRoot: z.string().min(1),
    assetRef: z.string().min(1),
    planId: z.string().min(1),
    runId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/),
    podAlias: z.string().min(1),
    engagementRef: z.string().min(1),
    assessedAt: z.string().datetime(),
    overlayPaths: z.array(z.string().min(1)).optional(),
    adaptationRef: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    gates: z
      .array(
        z
          .object({ adapterId: z.string().min(1), required: z.boolean() })
          .strict(),
      )
      .min(1),
  })
  .strict();

const confidenceSchema = z.enum(["DECLARED", "OBSERVED", "UNKNOWN"]);
const activationModeSchema = z.enum(["ADAPT", "BOOTSTRAP", "EXTEND"]);
export const builderIntentSchema = z
  .object({
    schemaVersion: z.literal("shape.builder-intent.v1"),
    requestDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    useCaseAlias: z.string().min(1),
    businessOutcome: z.string().min(8),
    requiredCapabilities: z.array(z.string().min(1)).min(1),
    targetPlatforms: z.array(z.string().min(1)).min(1),
    constraints: z.array(z.string().min(1)).min(1),
  })
  .strict();
const builderCandidateSchema = z
  .object({
    assetRef: z.string().min(1),
    artifactDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    kind: z.string().min(1),
    recordType: z.enum(["AGENT", "CUSTOM", "MCP", "SKILL"]),
    status: z.literal("APPROVED"),
    displayName: z.string().min(1),
    description: z.string().min(1),
    matchedOn: z.array(z.string().min(1)).min(1),
    prerequisites: z.array(z.string().min(1)),
    knownLimitations: z.array(z.string().min(1)).min(1),
  })
  .strict();
export const builderDiscoverySchema = z
  .object({
    schemaVersion: z.literal("shape.builder-discovery.v1"),
    discoveryId: z.string().min(1),
    requestDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    intentDigest: z.string().min(1),
    useCaseAlias: z.string().min(1),
    registryTool: z.literal("search_discoverable_registry_records"),
    authorization: z.literal("AWS_RAM_CONSUMER"),
    registryEvidenceDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    candidates: z.array(builderCandidateSchema).min(1),
    rawPromptStored: z.literal(false),
    rawRegistryResponseStored: z.literal(false),
  })
  .strict();
export const builderSelectionSchema = z
  .object({
    schemaVersion: z.literal("shape.builder-selection.v1"),
    selectionId: z.string().min(1),
    discoveryId: z.string().min(1),
    intentDigest: z.string().min(1),
    useCaseAlias: z.string().min(1),
    mode: activationModeSchema,
    selectedAssetRefs: z.array(z.string().min(1)).min(1),
    approvedByAlias: z.string().min(1),
    approvedAt: z.string().min(1),
    decision: z.literal("APPROVE_EXACT_SELECTION"),
    approvalMechanism: z.enum([
      "CODING_AGENT_CONFIRMATION",
      "MCP_FORM_ELICITATION",
      "TERMINAL_CONFIRMATION",
    ]),
    humanApproved: z.literal(true),
    automaticSelection: z.literal(false),
    rawPromptStored: z.literal(false),
  })
  .strict();
const assetKindSchema = z.union([
  z.enum([
    "AGENT",
    "DECISION_RECORD",
    "DELIVERY_GUIDE",
    "DOMAIN_PACK",
    "EVALUATION_PACK",
    "HARNESS_BLUEPRINT",
    "MCP",
    "POLICY_PACK",
    "SKILL",
  ]),
  z.string().regex(/^com\.[a-z0-9.-]+$/),
]);

const assetSchema = z
  .object({
    schemaVersion: z.literal("shape.asset.v1"),
    kind: assetKindSchema,
    recordType: z.enum(["AGENT", "CUSTOM", "MCP", "SKILL"]),
    name: z.string().min(1),
    displayName: z.string().min(1),
    version: z.string().min(1),
    owner: z
      .object({
        primary: z.string().min(1),
        secondary: z.string().min(1),
      })
      .strict(),
    tier: z.enum(["COMMUNITY", "VERIFIED"]),
    description: z.string().min(1),
    changelog: z.array(
      z
        .object({
          version: z.string().min(1),
          date: z.string().min(1),
          change: z.string().min(1),
          authorAlias: z.string().min(1),
        })
        .strict(),
    ),
    source: z
      .object({
        uri: z.string().min(1),
        immutableRef: z.string().min(1),
        digest: z.string().min(1),
        license: z.string().min(1),
        provenance: z.enum(["DERIVED", "GENERALIZED", "ORIGINAL"]),
      })
      .strict(),
    applicability: z
      .object({
        useCaseFamilies: z.array(z.string()),
        businessTasks: z.array(z.string()),
        compatibleTargets: z.array(z.string()),
        prerequisites: z.array(z.string()),
        incompatibleWhen: z.array(z.string()),
      })
      .strict(),
    dependencies: z.array(z.string()),
    activationRecipeRefs: z.array(z.string()),
    proof: z
      .object({
        enforcement: z.enum(["DOCUMENTED", "GATED", "NONE"]),
        knownLimitations: z.array(z.string()),
        baselineEvaluation: z.string().optional(),
      })
      .strict(),
    dataBoundary: z
      .object({
        customerDataIncluded: z.literal(false),
        customerIdentifiersIncluded: z.literal(false),
        sanitizedForReuse: z.literal(true),
      })
      .strict(),
    lineage: z
      .object({
        derivedFrom: z.array(z.string()),
        replaces: z.array(z.string()),
        supersededBy: z.array(z.string()),
      })
      .strict(),
    classification: z
      .object({
        intakeCategory: z.string().optional(),
        harnessLayer: z.number().int().optional(),
        pathway: z.enum(["GROUND", "ORCHESTRATE", "PROVE"]).optional(),
      })
      .strict()
      .optional(),
    publicationState: z.enum([
      "DEPRECATED",
      "DRAFT",
      "PUBLISHED",
      "QUARANTINED",
    ]),
  })
  .strict();

const selectedAssetSchema = z
  .object({
    asset: assetSchema,
    artifactRoot: z.string().min(1),
    explicitlySelected: z.boolean(),
  })
  .strict();

const infrastructureSchema = z.array(
  z
    .object({
      alias: z.string(),
      system: z.enum([
        "CDK",
        "CLOUDFORMATION",
        "OTHER",
        "PULUMI",
        "TERRAFORM",
        "UNKNOWN",
      ]),
      confidence: confidenceSchema,
    })
    .strict(),
);
const deliveryPipelinesSchema = z.array(
  z
    .object({
      alias: z.string(),
      system: z.string(),
      requiredGateAliases: z.array(z.string()),
      confidence: confidenceSchema,
    })
    .strict(),
);
const agentPlatformsSchema = z.array(
  z
    .object({
      alias: z.string(),
      type: z.enum([
        "AGENTCORE",
        "CONTAINER",
        "FUNCTION",
        "KUBERNETES",
        "OTHER",
        "UNKNOWN",
      ]),
      confidence: confidenceSchema,
    })
    .strict(),
);
const networkZonesSchema = z.array(
  z
    .object({
      alias: z.string(),
      access: z.enum([
        "PRIVATE",
        "PUBLIC_EGRESS",
        "RESTRICTED_EGRESS",
        "UNKNOWN",
      ]),
      confidence: confidenceSchema,
    })
    .strict(),
);
const identityPatternsSchema = z.array(
  z
    .object({
      alias: z.string(),
      pattern: z.enum([
        "OTHER",
        "SERVICE_IDENTITY",
        "USER_DELEGATION",
        "WORKLOAD_IDENTITY",
        "UNKNOWN",
      ]),
      confidence: confidenceSchema,
    })
    .strict(),
);
const observabilitySchema = z.array(
  z
    .object({
      alias: z.string(),
      system: z.enum(["CLOUDWATCH", "OPENTELEMETRY", "OTHER", "UNKNOWN"]),
      confidence: confidenceSchema,
    })
    .strict(),
);
const customerCatalogsSchema = z.array(
  z
    .object({
      alias: z.string(),
      type: z.literal("AGENT_REGISTRY"),
      authorization: z.enum(["AWS_IAM", "JWT", "UNKNOWN"]),
      approvedRecordCount: z.number().int().nonnegative(),
      recordTypes: z.array(
        z.enum(["AGENT", "CUSTOM", "GATEWAY", "MCP", "SKILL"]),
      ),
      confidence: confidenceSchema,
    })
    .strict(),
);
const integrationEndpointsSchema = z.array(
  z
    .object({
      alias: z.string(),
      interface: z.enum([
        "DATABASE",
        "EVENT",
        "FILE",
        "GRAPHQL",
        "MCP",
        "OTHER",
        "QUEUE",
        "REST",
        "UNKNOWN",
      ]),
      capabilityAliases: z.array(z.string()),
      confidence: confidenceSchema,
    })
    .strict(),
);
const customerRulesSchema = z.array(
  z
    .object({
      ruleId: z.string(),
      statement: z.string(),
      confidence: confidenceSchema,
    })
    .strict(),
);

const baselineSchema = z
  .object({
    schemaVersion: z.literal("shape.customer-baseline.v1"),
    scope: z
      .object({
        useCaseAlias: z.string().min(1),
        repositoryPaths: z.array(z.string()),
      })
      .strict(),
    confirmedByAlias: z.string().min(1),
    completenessDisclaimer: z.string().min(1),
    repository: z
      .object({
        layout: z.enum([
          "MONOREPO",
          "MULTI_REPOSITORY",
          "SINGLE_PROJECT",
          "UNKNOWN",
        ]),
        primaryLanguages: z.array(z.string()),
        confidence: confidenceSchema,
      })
      .strict(),
    infrastructure: infrastructureSchema,
    deliveryPipelines: deliveryPipelinesSchema,
    agentPlatforms: agentPlatformsSchema,
    networkZones: networkZonesSchema,
    identityPatterns: identityPatternsSchema,
    observability: observabilitySchema,
    existingAssets: z.array(
      z
        .object({
          alias: z.string(),
          kind: z.enum([
            "AGENT",
            "DOMAIN_MODEL",
            "EVALUATION",
            "GATEWAY",
            "MCP",
            "OTHER",
            "POLICY",
            "PROJECT",
            "SKILL",
          ]),
          path: z.string(),
          version: z.string().optional(),
          confidence: confidenceSchema,
        })
        .strict(),
    ),
    customerCatalogs: customerCatalogsSchema,
    integrationEndpoints: integrationEndpointsSchema,
    customerRules: customerRulesSchema,
  })
  .strict();

const handoffSchema = z
  .object({
    tool: z.string().min(1),
    operation: z.string().min(1),
    workingDirectory: z.string().min(1),
    execution: z.literal("OPERATOR_REQUIRED"),
  })
  .strict();
export const recipeSchema = z
  .object({
    schemaVersion: z.literal("shape.activation-recipe.v1"),
    recipeId: z.string().min(1),
    version: z.string().min(1),
    description: z.string().min(1),
    blueprintRef: z.string().min(1),
    mode: activationModeSchema,
    components: z.array(
      z
        .object({
          assetRef: z.string().min(1),
          required: z.boolean(),
          purpose: z.string().min(1),
        })
        .strict(),
    ),
    placements: z.array(
      z
        .object({
          assetRef: z.string().min(1),
          sourcePath: z.string().min(1),
          targetPath: z.string().min(1),
          strategy: z.enum([
            "CONFIGURE",
            "COPY",
            "MERGE_JSON",
            "MERGE_YAML",
            "REFERENCE",
          ]),
          onConflict: z.literal("STAGE_FOR_REVIEW"),
        })
        .strict(),
    ),
    requiredInputs: z.array(
      z
        .object({
          key: z.string().min(1),
          description: z.string().min(1),
          required: z.boolean(),
          sensitivity: z.enum(["NON_SECRET", "SECRET_REFERENCE"]),
        })
        .strict(),
    ),
    validations: z.array(
      z
        .object({
          checkId: z.string().min(1),
          validator: z.string().min(1),
          target: z.string().min(1),
          required: z.boolean(),
        })
        .strict(),
    ),
    handoffs: z.array(handoffSchema),
  })
  .strict();

const planSchema = z
  .object({
    schemaVersion: z.literal("shape.activation-plan.v1"),
    planId: z.string().min(1),
    mode: activationModeSchema,
    baselineRef: z.string().min(1),
    recipeRef: z.string().min(1),
    assetRefs: z.array(z.string()),
    dryRun: z.literal(true),
    actions: z.array(
      z
        .object({
          actionId: z.string().min(1),
          classification: z.enum([
            "ADD_NEW",
            "CONFIGURE_EXISTING",
            "CUSTOMER_INPUT_REQUIRED",
            "REUSE_EXISTING",
            "REVIEW_CONFLICT",
            "UNSUPPORTED",
          ]),
          assetRef: z.string().min(1),
          sourcePath: z.string().min(1),
          sourceDigest: z.string().min(1),
          targetPath: z.string().min(1),
          rationale: z.string().min(1),
          dependsOn: z.array(z.string()),
        })
        .strict(),
    ),
    handoffs: z.array(handoffSchema),
    unresolved: z.array(
      z
        .object({
          questionId: z.string().min(1),
          question: z.string().min(1),
          blocks: z.array(z.string()),
        })
        .strict(),
    ),
  })
  .strict();

export const inspectInputSchema = z
  .object({
    repoRoot: z.string().min(1),
    allowlist: z.array(z.string().min(1)).min(1),
    confirmedByAlias: z.string().min(1),
    useCaseAlias: z.string().min(1),
    declared: z
      .object({
        repositoryLayout: z
          .enum(["MONOREPO", "MULTI_REPOSITORY", "SINGLE_PROJECT", "UNKNOWN"])
          .optional(),
        primaryLanguages: z.array(z.string()).optional(),
        infrastructure: infrastructureSchema.optional(),
        deliveryPipelines: deliveryPipelinesSchema.optional(),
        agentPlatforms: agentPlatformsSchema.optional(),
        networkZones: networkZonesSchema.optional(),
        identityPatterns: identityPatternsSchema.optional(),
        observability: observabilitySchema.optional(),
        customerCatalogs: customerCatalogsSchema.optional(),
        integrationEndpoints: integrationEndpointsSchema.optional(),
        customerRules: customerRulesSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const verifyRegistryCandidatesInputSchema = z
  .object({
    intent: builderIntentSchema,
    candidates: z
      .array(
        z
          .object({
            assetRef: z.string().min(1),
            matchedOn: z.array(z.string().min(1)).min(1),
            record: z
              .object({
                recordId: z.string().min(1),
                name: z.string().min(1),
                recordType: z.enum(["AGENT", "CUSTOM", "MCP", "SKILL"]),
                recordVersion: z.string().min(1),
                status: z.literal("APPROVED"),
                displayName: z.string().min(1).optional(),
                description: z.string().min(1).optional(),
                descriptors: z.record(z.string(), z.unknown()),
              })
              .strict(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const approveSelectionInputSchema = z
  .object({
    discovery: builderDiscoverySchema,
    selectedAssetRefs: z.array(z.string().min(1)).min(1),
    approvedByAlias: z.string().min(1),
    mode: activationModeSchema,
  })
  .strict();

export const approvePlanInputSchema = z
  .object({
    selectionApproval: builderSelectionSchema,
    plan: planSchema,
    approvedByAlias: z.string().min(1),
  })
  .strict();

export const planInputSchema = z
  .object({
    repoRoot: z.string().min(1),
    baseline: baselineSchema,
    selectedAssets: z.array(selectedAssetSchema),
    recipe: recipeSchema,
    mode: activationModeSchema,
    inputs: z.record(z.string(), z.string()).optional(),
  })
  .strict();

export const applyInputSchema = z
  .object({
    discovery: builderDiscoverySchema,
    selectionApproval: builderSelectionSchema,
    planApproval: z
      .object({
        schemaVersion: z.literal("shape.builder-plan-approval.v1"),
        approvalId: z.string().min(1),
        selectionId: z.string().min(1),
        planId: z.string().min(1),
        approvedByAlias: z.string().min(1),
        approvedAt: z.string().min(1),
        decision: z.literal("APPROVE_EXACT_PLAN"),
        approvalMechanism: z.enum([
          "CODING_AGENT_CONFIRMATION",
          "MCP_FORM_ELICITATION",
          "TERMINAL_CONFIRMATION",
        ]),
        humanApproved: z.literal(true),
        automaticApproval: z.literal(false),
      })
      .strict(),
    repoRoot: z.string().min(1),
    plan: planSchema,
    recipe: recipeSchema,
    selectedAssets: z.array(selectedAssetSchema),
    confirm: z.literal(true),
    activatedAt: z.string().min(1),
    actorAlias: z.string().min(1),
  })
  .strict();

export const proofInputSchema = z
  .object({
    repoRoot: z.string().min(1),
    assetRef: z.string().min(1),
    planId: z.string().min(1),
    podAlias: z.string().min(1),
    engagementRef: z.string().min(1),
    assessedAt: z.string().min(1),
    checks: z
      .array(
        z
          .object({
            checkId: z.string().min(1),
            checkType: z.enum([
              "DOMAIN",
              "EVALUATION",
              "HARNESS",
              "MCP",
              "OTHER",
              "POLICY",
              "SKILL",
            ]),
            required: z.boolean(),
            outcome: z.enum(["FAIL", "NOT_RUN", "PASS"]),
            evidenceRef: z.string().min(1),
            metricAlias: z.string().optional(),
            observedValue: z.number().finite().optional(),
            threshold: z.number().finite().optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const promoteInputSchema = z
  .object({
    repoRoot: z.string().min(1),
    candidateDir: z.string().min(1),
    asset: assetSchema,
    proposedVersion: z.string().min(1),
    sourcePaths: z.array(z.string().min(1)).min(1),
    preparedAt: z.string().min(1),
    preparedByAlias: z.string().min(1),
    reproduction: z.enum(["PARTNER_OWNED", "SYNTHETIC"]),
    syntheticRoot: z.string().min(1).optional(),
    scope: z.enum(["CUSTOMER_SPECIFIC", "REUSABLE"]),
    catalogAssets: z.array(assetSchema).optional(),
  })
  .strict();

export const checkUpstreamInputSchema = z
  .object({
    repoRoot: z.string().min(1),
    currentAssets: z.array(
      z
        .object({
          name: z.string().min(1),
          version: z.string().min(1),
          status: z.enum(["CURRENT", "DEPRECATED", "QUARANTINED"]),
          reason: z.string().optional(),
        })
        .strict(),
    ),
  })
  .strict();
