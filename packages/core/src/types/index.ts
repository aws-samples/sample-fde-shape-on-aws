export type JsonPrimitive = boolean | null | number | string;
export type JsonValue =
  JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type Confidence = "DECLARED" | "OBSERVED" | "UNKNOWN";
export type ActivationMode = "ADAPT" | "BOOTSTRAP" | "EXTEND";
export type AssetTier = "COMMUNITY" | "VERIFIED";
export type AssetKind =
  | "AGENT"
  | "DECISION_RECORD"
  | "DELIVERY_GUIDE"
  | "DOMAIN_PACK"
  | "EVALUATION_PACK"
  | "HARNESS_BLUEPRINT"
  | "MCP"
  | "POLICY_PACK"
  | "SKILL"
  | `com.${string}`;

export interface ShapeAsset {
  schemaVersion: "shape.asset.v1";
  kind: AssetKind;
  recordType: "AGENT" | "CUSTOM" | "MCP" | "SKILL";
  name: string;
  displayName: string;
  version: string;
  owner: {
    primary: string;
    secondary: string;
  };
  tier: AssetTier;
  description: string;
  changelog: Array<{
    version: string;
    date: string;
    change: string;
    authorAlias: string;
  }>;
  source: {
    uri: string;
    immutableRef: string;
    digest: string;
    license: string;
    provenance: "DERIVED" | "GENERALIZED" | "ORIGINAL";
  };
  applicability: {
    useCaseFamilies: string[];
    businessTasks: string[];
    compatibleTargets: string[];
    prerequisites: string[];
    incompatibleWhen: string[];
  };
  dependencies: string[];
  activationRecipeRefs: string[];
  proof: {
    enforcement: "DOCUMENTED" | "GATED" | "NONE";
    knownLimitations: string[];
    baselineEvaluation?: string;
  };
  dataBoundary: {
    customerDataIncluded: false;
    customerIdentifiersIncluded: false;
    sanitizedForReuse: true;
  };
  lineage: {
    derivedFrom: string[];
    replaces: string[];
    supersededBy: string[];
  };
  classification?: {
    intakeCategory?: string;
    harnessLayer?: number;
    pathway?: "GROUND" | "ORCHESTRATE" | "PROVE";
  };
  publicationState: "DEPRECATED" | "DRAFT" | "PUBLISHED" | "QUARANTINED";
}

export interface ActivationPlacement {
  assetRef: string;
  sourcePath: string;
  targetPath: string;
  strategy: "CONFIGURE" | "COPY" | "MERGE_JSON" | "MERGE_YAML" | "REFERENCE";
  onConflict: "STAGE_FOR_REVIEW";
}

export interface ActivationRecipe {
  schemaVersion: "shape.activation-recipe.v1";
  recipeId: string;
  version: string;
  description: string;
  blueprintRef: string;
  mode: ActivationMode;
  components: Array<{
    assetRef: string;
    required: boolean;
    purpose: string;
  }>;
  placements: ActivationPlacement[];
  requiredInputs: Array<{
    key: string;
    description: string;
    required: boolean;
    sensitivity: "NON_SECRET" | "SECRET_REFERENCE";
  }>;
  validations: Array<{
    checkId: string;
    validator: string;
    target: string;
    required: boolean;
  }>;
  handoffs: NativeToolHandoff[];
}

export interface NativeToolHandoff {
  tool: string;
  operation: string;
  workingDirectory: string;
  execution: "OPERATOR_REQUIRED";
}

export interface CustomerBaseline {
  schemaVersion: "shape.customer-baseline.v1";
  scope: {
    useCaseAlias: string;
    repositoryPaths: string[];
  };
  confirmedByAlias: string;
  completenessDisclaimer: string;
  repository: {
    layout: "MONOREPO" | "MULTI_REPOSITORY" | "SINGLE_PROJECT" | "UNKNOWN";
    primaryLanguages: string[];
    confidence: Confidence;
  };
  infrastructure: Array<{
    alias: string;
    system:
      "CDK" | "CLOUDFORMATION" | "OTHER" | "PULUMI" | "TERRAFORM" | "UNKNOWN";
    confidence: Confidence;
  }>;
  deliveryPipelines: Array<{
    alias: string;
    system: string;
    requiredGateAliases: string[];
    confidence: Confidence;
  }>;
  agentPlatforms: Array<{
    alias: string;
    type:
      | "AGENTCORE"
      | "CONTAINER"
      | "FUNCTION"
      | "KUBERNETES"
      | "OTHER"
      | "UNKNOWN";
    confidence: Confidence;
  }>;
  networkZones: Array<{
    alias: string;
    access: "PRIVATE" | "PUBLIC_EGRESS" | "RESTRICTED_EGRESS" | "UNKNOWN";
    confidence: Confidence;
  }>;
  identityPatterns: Array<{
    alias: string;
    pattern:
      | "OTHER"
      | "SERVICE_IDENTITY"
      | "USER_DELEGATION"
      | "WORKLOAD_IDENTITY"
      | "UNKNOWN";
    confidence: Confidence;
  }>;
  observability: Array<{
    alias: string;
    system: "CLOUDWATCH" | "OPENTELEMETRY" | "OTHER" | "UNKNOWN";
    confidence: Confidence;
  }>;
  existingAssets: Array<{
    alias: string;
    kind:
      | "AGENT"
      | "DOMAIN_MODEL"
      | "EVALUATION"
      | "GATEWAY"
      | "MCP"
      | "OTHER"
      | "POLICY"
      | "PROJECT"
      | "SKILL";
    path: string;
    version?: string;
    confidence: Confidence;
  }>;
  customerCatalogs: Array<{
    alias: string;
    type: "AGENT_REGISTRY";
    authorization: "AWS_IAM" | "JWT" | "UNKNOWN";
    approvedRecordCount: number;
    recordTypes: Array<"AGENT" | "CUSTOM" | "GATEWAY" | "MCP" | "SKILL">;
    confidence: Confidence;
  }>;
  integrationEndpoints: Array<{
    alias: string;
    interface:
      | "DATABASE"
      | "EVENT"
      | "FILE"
      | "GRAPHQL"
      | "MCP"
      | "OTHER"
      | "QUEUE"
      | "REST"
      | "UNKNOWN";
    capabilityAliases: string[];
    confidence: Confidence;
  }>;
  customerRules: Array<{
    ruleId: string;
    statement: string;
    confidence: Confidence;
  }>;
}

export type PlanClassification =
  | "ADD_NEW"
  | "CONFIGURE_EXISTING"
  | "CUSTOMER_INPUT_REQUIRED"
  | "REUSE_EXISTING"
  | "REVIEW_CONFLICT"
  | "UNSUPPORTED";

export interface ActivationAction {
  actionId: string;
  classification: PlanClassification;
  assetRef: string;
  sourcePath: string;
  sourceDigest: string;
  targetPath: string;
  rationale: string;
  dependsOn: string[];
}

export interface ActivationPlan {
  schemaVersion: "shape.activation-plan.v1";
  planId: string;
  mode: ActivationMode;
  baselineRef: string;
  recipeRef: string;
  assetRefs: string[];
  dryRun: true;
  actions: ActivationAction[];
  handoffs: NativeToolHandoff[];
  unresolved: Array<{
    questionId: string;
    question: string;
    blocks: string[];
  }>;
}

export interface ActivationManifestEntry {
  sequence: number;
  assetRef: string;
  recipeRef: string;
  sourceDigest: string;
  currentDigest: string;
  targetPaths: string[];
  planId: string;
  activatedAt: string;
  actorAlias: string;
  state:
    | "CONFLICT_STAGED"
    | "CUSTOMER_MODIFIED"
    | "UNCHANGED"
    | "UPSTREAM_AVAILABLE";
  digestVerification:
    | { status: "VERIFIED" }
    | {
        status: "OVERRIDDEN";
        observedDigest: string;
        reason: string;
        actorAcknowledged: true;
      };
  provenance: {
    origin: "PARTNER_ASSET";
    originAssetRef: string;
    appliedPlanId: string;
  };
}

export interface ActivationManifest {
  schemaVersion: "shape.activation-manifest.v1";
  manifestRevision: number;
  entries: ActivationManifestEntry[];
}

export interface ApplyResult {
  schemaVersion: "shape.apply-result.v1";
  planId: string;
  written: string[];
  staged: string[];
  reused: string[];
  skipped: Array<{
    targetPath: string;
    reason: string;
  }>;
  manifestPath: string;
}

export interface ProofAttestation {
  schemaVersion: "shape.proof-attestation.v1";
  attestationId: string;
  assetRef: string;
  planId: string;
  manifestRef: string;
  podAlias: string;
  engagementRef: string;
  assessedAt: string;
  result: "INELIGIBLE" | "NOT_PROVEN" | "PROVEN";
  eligibleForPartnerEvidence: boolean;
  checks: Array<{
    checkId: string;
    checkType:
      | "DOMAIN"
      | "EVALUATION"
      | "HARNESS"
      | "MCP"
      | "OTHER"
      | "POLICY"
      | "SKILL";
    required: boolean;
    outcome: "FAIL" | "NOT_RUN" | "PASS";
    metricAlias?: string;
    observedValue?: number;
    threshold?: number;
    evidenceRef: string;
  }>;
  integrity: {
    overrideUsed: boolean;
  };
  evidenceBoundary: {
    rawEvidenceIncluded: false;
    customerIdentifiersIncluded: false;
    promptsIncluded: false;
    tracesIncluded: false;
  };
}

export interface PromotionCandidate {
  schemaVersion: "shape.promotion-candidate.v1";
  candidateId: string;
  assetRef: string;
  proposedVersion: string;
  preparedAt: string;
  preparedByAlias: string;
  reproduction: "PARTNER_OWNED" | "SYNTHETIC";
  status: "PREPARED_FOR_REVIEW";
  files: Array<{
    path: string;
    digest: string;
  }>;
  overlaps: Array<{
    assetRef: string;
    score: number;
    band: "HIGH" | "LOW" | "MEDIUM";
  }>;
}

export type UpstreamState =
  | "CURRENT"
  | "CUSTOMER_MODIFIED"
  | "DEPRECATED"
  | "SUPERSEDED"
  | "UNRESOLVABLE";

export interface UpstreamReport {
  schemaVersion: "shape.upstream-report.v1";
  entries: Array<{
    assetRef: string;
    targetPath: string;
    state: UpstreamState;
    currentVersion?: string;
    reason?: string;
  }>;
}

export interface PartnerLifecycleEvent {
  schemaVersion: "shape.events.v1";
  eventId: string;
  eventType:
    | "SHAPE.AssetActivated"
    | "SHAPE.AssetDiscovered"
    | "SHAPE.AssetFetched"
    | "SHAPE.AssetPromoted"
    | "SHAPE.AssetProven"
    | "SHAPE.AssetRediscovered";
  occurredAt: string;
  assetRef: string;
  podAlias: string;
  engagementRef: string;
  source: "SHAPE_CLI" | "SHAPE_MCP";
  activationMode?: ActivationMode;
  proofResult?: "INELIGIBLE" | "NOT_PROVEN" | "PROVEN";
  attestationRef?: string;
}

export interface SelectedAsset {
  asset: ShapeAsset;
  artifactRoot: string;
  explicitlySelected: boolean;
}

export interface ForceDigestOverride {
  interactive: true;
  reason: string;
}
