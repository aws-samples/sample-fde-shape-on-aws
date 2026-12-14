import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import * as shape from "../../packages/core/dist/index.js";
import {
  createDocumentCatalog,
  prepareDocumentEngagement,
} from "../../reference/partner-extension/workflow.mjs";

const at = "2026-11-17T20:00:00.000Z";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shape-workflows-"));
  const catalog = await createDocumentCatalog(join(root, "catalog"));
  const prepared = await prepareDocumentEngagement(
    join(root, "customer"),
    catalog,
  );
  prepared.recipe.handoffs = [
    {
      tool: "partner-document-runtime",
      operation: "document-freshness",
      workingDirectory: ".",
      execution: "OPERATOR_REQUIRED",
    },
  ];
  const bundle = await shape.buildArtifactBundle(catalog.artifactRoot);
  const assets = [catalog.asset, catalog.blueprint].map((asset, index) => ({
    ...asset,
    dependencies: index ? [shape.assetRef(catalog.asset)] : [],
    applicability: {
      ...asset.applicability,
      compatibleTargets: ["document-runtime"],
    },
    source: {
      ...asset.source,
      uri: `s3://synthetic-partner-artifacts/assets/${index}?versionId=exact-version`,
      immutableRef: "versionId:exact-version",
      digest: bundle.digest,
    },
  }));
  const records = assets.map((asset, index) => ({
    recordId: `record-${index}`,
    status: "APPROVED" as const,
    ...shape.serializeRegistryRecord(asset),
  }));
  const byRef = new Map(
    records.map((record) => [
      `${record.name.slice("shape.".length)}@${record.recordVersion}`,
      record,
    ]),
  );
  const ports = {
    getApprovedRecord: vi.fn(async (ref: string) => {
      const record = byRef.get(ref);
      if (!record) throw new Error("No exact approved record.");
      return record;
    }),
    getArtifact: vi.fn(async (reference: shape.ExactS3ArtifactReference) => ({
      ...reference,
      bytes: bundle.bytes,
    })),
  };
  const intent = {
    schemaVersion: "shape.builder-intent.v1" as const,
    requestDigest: shape.sha256Bytes("Synthetic document-review problem."),
    useCaseAlias: "document-review",
    businessOutcome: "Use an approved document freshness policy.",
    requiredCapabilities: ["evidence-freshness"],
    targetPlatforms: ["document-runtime"],
    constraints: ["preserve-customer-files"],
  };
  return {
    root,
    prepared,
    assets,
    records,
    byRef,
    ports,
    intent,
    rootRef: shape.assetRef(assets[1]!),
    componentRef: shape.assetRef(assets[0]!),
  };
}

async function selection(context: Awaited<ReturnType<typeof fixture>>) {
  const resolved = await shape.resolveSelectionWorkflow(
    {
      intent: context.intent,
      offeredAssetRefs: [context.rootRef],
      rootAssetRef: context.rootRef,
    },
    context.ports,
  );
  const selectionApproval = shape.approveBuilderSelection({
    discovery: resolved.discovery,
    selectedAssetRefs: resolved.selectedAssetRefs,
    approvedByAlias: "fixture-owner",
    approvedAt: at,
    approvalMechanism: "TERMINAL_CONFIRMATION",
    mode: "EXTEND",
  });
  return { ...resolved, selectionApproval };
}

async function preparation(context: Awaited<ReturnType<typeof fixture>>) {
  const selected = await selection(context);
  const prepared = await shape.prepareActivationWorkflow(
    {
      discovery: selected.discovery,
      selectionApproval: selected.selectionApproval,
      repoRoot: context.prepared.repoRoot,
      artifactsRoot: join(context.root, "verified-assets"),
      inspection: {
        allowlist: ["README.md"],
        confirmedByAlias: "fixture-owner",
        useCaseAlias: "document-review",
      },
      recipe: context.prepared.recipe,
      mode: "EXTEND",
    },
    context.ports,
  );
  return { selected, prepared };
}

describe("maintained scenario-neutral SHAPE workflows", () => {
  it("enforces trusted host limits before decoding a fetched activation artifact", async () => {
    const context = await fixture();
    const selected = await selection(context);
    await expect(
      shape.runWorkflowOperation(
        "prepare-activation",
        {
          discovery: selected.discovery,
          selectionApproval: selected.selectionApproval,
          repoRoot: context.prepared.repoRoot,
          artifactsRoot: join(context.root, "bounded-assets"),
          inspection: {
            allowlist: ["README.md"],
            confirmedByAlias: "fixture-owner",
            useCaseAlias: "document-review",
          },
          recipe: context.prepared.recipe,
          mode: "EXTEND",
        },
        { ports: context.ports, artifactLimits: { maxArtifactBytes: 1 } },
      ),
    ).rejects.toMatchObject({ code: "E_RESOURCE_LIMIT" });
  });

  it("resolves exact dependencies through Registry ports without fetching artifacts", async () => {
    const context = await fixture();
    const result = await selection(context);
    expect(result.selectedAssetRefs).toEqual(
      [context.rootRef, context.componentRef].sort(),
    );
    expect(result.discovery.candidates).toHaveLength(2);
    expect(
      result.discovery.candidates.find(
        (candidate) => candidate.assetRef === context.componentRef,
      )?.kind,
    ).toBe("com.project-shape.com");
    expect(context.ports.getApprovedRecord).toHaveBeenCalledTimes(2);
    expect(context.ports.getArtifact).not.toHaveBeenCalled();
  });

  it("rejects an unoffered root before calling any Registry port", async () => {
    const context = await fixture();
    await expect(
      shape.resolveSelectionWorkflow(
        {
          intent: context.intent,
          offeredAssetRefs: [context.componentRef],
          rootAssetRef: context.rootRef,
        },
        context.ports,
      ),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(context.ports.getApprovedRecord).not.toHaveBeenCalled();
  });

  it("snapshots discovery intent and root before awaiting trusted Registry ports", async () => {
    const context = await fixture();
    const input = {
      intent: structuredClone(context.intent),
      offeredAssetRefs: [context.rootRef],
      rootAssetRef: context.rootRef,
    };
    context.ports.getApprovedRecord.mockImplementationOnce(async (ref) => {
      input.rootAssetRef = context.componentRef;
      input.intent.businessOutcome = "A different objective not requested.";
      return context.byRef.get(ref)!;
    });
    const resolved = await shape.resolveSelectionWorkflow(input, context.ports);
    expect(resolved.rootAssetRef).toBe(context.rootRef);
    expect(resolved.discovery.intentDigest).toBe(
      shape.sha256Canonical(context.intent),
    );
  });

  it("rejects duplicate offered refs and cyclic dependency metadata", async () => {
    const context = await fixture();
    await expect(
      shape.resolveSelectionWorkflow(
        {
          intent: context.intent,
          offeredAssetRefs: [context.rootRef, context.rootRef],
          rootAssetRef: context.rootRef,
        },
        context.ports,
      ),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    const component = context.byRef.get(context.componentRef)!;
    const body = JSON.parse(component.descriptors.custom!.data!);
    body.dependencies = [context.rootRef];
    component.descriptors.custom!.data = JSON.stringify(body);
    await expect(selection(context)).rejects.toMatchObject({
      code: "E_CONFLICT",
    });
  });

  it("rejects wrong versions or nonapproved records", async () => {
    const context = await fixture();
    context.ports.getApprovedRecord.mockImplementationOnce(async () => ({
      ...context.records[1]!,
      recordVersion: "9.9.9",
    }));
    await expect(selection(context)).rejects.toMatchObject({
      code: "E_CONFLICT",
    });
    context.ports.getApprovedRecord.mockImplementationOnce(
      async () => ({ ...context.records[1]!, status: "DRAFT" }) as never,
    );
    await expect(selection(context)).rejects.toMatchObject({
      code: "E_CONFLICT",
    });
  });

  it("rejects malformed approved Registry descriptors as contract failures", async () => {
    const context = await fixture();
    context.records[1]!.descriptors.custom!.data = "{malformed";
    await expect(selection(context)).rejects.toMatchObject({
      code: "E_SCHEMA_INVALID",
    });
    expect(context.ports.getArtifact).not.toHaveBeenCalled();
  });

  it("loads a native asset template and activation recipe only from verified bytes", async () => {
    const context = await fixture();
    const nativeAsset = {
      ...context.assets[0]!,
      kind: "SKILL" as const,
      recordType: "SKILL" as const,
    };
    const nativeRef = shape.assetRef(nativeAsset);
    const recipe = {
      ...context.prepared.recipe,
      components: context.prepared.recipe.components.map((component) => ({
        ...component,
        assetRef: nativeRef,
      })),
      placements: context.prepared.recipe.placements.map((placement) => ({
        ...placement,
        assetRef: nativeRef,
      })),
    };
    const template = {
      ...nativeAsset,
      source: {
        license: nativeAsset.source.license,
        provenance: nativeAsset.source.provenance,
      },
    };
    const sourceRoot = context.prepared.selectedAssets[0]!.artifactRoot;
    await writeFile(
      join(sourceRoot, "asset-template.json"),
      shape.canonicalizeJson(template),
    );
    await writeFile(
      join(sourceRoot, "activation-recipe.json"),
      shape.canonicalizeJson(recipe),
    );
    const bundle = await shape.buildArtifactBundle(sourceRoot);
    const boundNative = {
      ...nativeAsset,
      source: { ...nativeAsset.source, digest: bundle.digest },
    };
    const boundBlueprint = {
      ...context.assets[1]!,
      dependencies: [nativeRef],
      source: { ...context.assets[1]!.source, digest: bundle.digest },
    };
    context.byRef.clear();
    context.byRef.set(nativeRef, {
      recordId: "native-record",
      status: "APPROVED",
      ...shape.serializeRegistryRecord(boundNative, {
        recordType: "SKILL",
        descriptor: {
          data: "# Document freshness\nApply the declared freshness gate.",
          dataSchemaVersion: "1.0.0",
        },
      }),
    });
    context.byRef.set(context.rootRef, {
      recordId: "blueprint-record",
      status: "APPROVED",
      ...shape.serializeRegistryRecord(boundBlueprint),
    });
    context.ports.getArtifact.mockImplementation(async (reference) => ({
      ...reference,
      bytes: bundle.bytes,
    }));
    const selected = await selection(context);
    const prepared = await shape.prepareActivationWorkflow(
      {
        discovery: selected.discovery,
        selectionApproval: selected.selectionApproval,
        repoRoot: context.prepared.repoRoot,
        artifactsRoot: join(context.root, "verified-assets"),
        inspection: {
          allowlist: ["README.md"],
          confirmedByAlias: "fixture-owner",
          useCaseAlias: "document-review",
        },
        recipeSource: {
          assetRef: context.rootRef,
          path: "activation-recipe.json",
        },
        mode: "EXTEND",
      },
      context.ports,
    );
    expect(prepared.recipe).toEqual(recipe);
    expect(
      prepared.selectedAssets.find(
        ({ asset }) => shape.assetRef(asset) === nativeRef,
      )?.asset.recordType,
    ).toBe("SKILL");
    expect(prepared.plan.dryRun).toBe(true);
  });

  it("plans, activates and inspects actual files through existing primitives", async () => {
    const context = await fixture();
    const selected = await selection(context);
    const prepared = await shape.prepareActivationWorkflow(
      {
        discovery: selected.discovery,
        selectionApproval: selected.selectionApproval,
        repoRoot: context.prepared.repoRoot,
        artifactsRoot: join(context.root, "verified-assets"),
        inspection: {
          allowlist: ["README.md"],
          confirmedByAlias: "fixture-owner",
          useCaseAlias: "document-review",
        },
        recipe: context.prepared.recipe,
        mode: "EXTEND",
      },
      context.ports,
    );
    expect(prepared.selectedAssets).toHaveLength(2);
    expect(prepared.plan.dryRun).toBe(true);
    await expect(
      readFile(join(context.prepared.repoRoot, "document-review/policy.json")),
    ).rejects.toThrow();
    const planApproval = shape.approveBuilderPlan({
      approval: selected.selectionApproval,
      plan: prepared.plan,
      approvedByAlias: "fixture-owner",
      approvedAt: at,
      approvalMechanism: "TERMINAL_CONFIRMATION",
    });
    const activated = await shape.activateWorkflow({
      repoRoot: context.prepared.repoRoot,
      plan: prepared.plan,
      recipe: prepared.recipe,
      selectedAssets: prepared.selectedAssets,
      artifactVerificationDigest: prepared.artifactVerificationDigest,
      discovery: selected.discovery,
      selectionApproval: selected.selectionApproval,
      planApproval,
      confirm: true,
      activatedAt: at,
      actorAlias: "fixture-owner",
    });
    expect(activated.applyResult.written).toContain(
      "document-review/DECISION.md",
    );
    expect(activated.provenance.activatedAssetRefs).toContain(
      context.componentRef,
    );
    const installed = await shape.inspectActivationWorkflow({
      repoRoot: context.prepared.repoRoot,
      planId: prepared.plan.planId,
    });
    expect(installed.entries).toHaveLength(1);
    expect(
      await readFile(
        join(context.prepared.repoRoot, "document-review/DECISION.md"),
        "utf8",
      ),
    ).toContain("Alternative rejected:");
  });

  it("does not let a caller replace approved bytes by recomputing its own verification binding", async () => {
    const context = await fixture();
    const selected = await selection(context);
    const prepared = await shape.prepareActivationWorkflow(
      {
        discovery: selected.discovery,
        selectionApproval: selected.selectionApproval,
        repoRoot: context.prepared.repoRoot,
        artifactsRoot: join(context.root, "verified-assets"),
        inspection: {
          allowlist: ["README.md"],
          confirmedByAlias: "fixture-owner",
          useCaseAlias: "document-review",
        },
        recipe: context.prepared.recipe,
        mode: "EXTEND",
      },
      context.ports,
    );
    const substituted = structuredClone(prepared.selectedAssets);
    const component = substituted.find(
      ({ asset }) => shape.assetRef(asset) === context.componentRef,
    )!;
    await writeFile(
      join(component.artifactRoot, "policy.json"),
      JSON.stringify({ maxAgeDays: 9999 }),
    );
    component.asset.source.digest = (
      await shape.buildArtifactBundle(component.artifactRoot)
    ).digest;
    const substitutedPlan = await shape.planActivation({
      repoRoot: context.prepared.repoRoot,
      baseline: prepared.baseline,
      selectedAssets: substituted,
      recipe: prepared.recipe,
      mode: "EXTEND",
    });
    const planApproval = shape.approveBuilderPlan({
      approval: selected.selectionApproval,
      plan: substitutedPlan,
      approvedByAlias: "fixture-owner",
      approvedAt: at,
      approvalMechanism: "TERMINAL_CONFIRMATION",
    });
    await expect(
      shape.activateWorkflow({
        repoRoot: context.prepared.repoRoot,
        plan: substitutedPlan,
        recipe: prepared.recipe,
        selectedAssets: substituted,
        artifactVerificationDigest:
          shape.workflowArtifactVerificationDigest(substituted),
        discovery: selected.discovery,
        selectionApproval: selected.selectionApproval,
        planApproval,
        confirm: true,
        activatedAt: at,
        actorAlias: "fixture-owner",
      }),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    await expect(
      readFile(join(context.prepared.repoRoot, "document-review/policy.json")),
    ).rejects.toThrow();
  });

  it("snapshots a prepared plan's input before an awaited Registry refresh", async () => {
    const context = await fixture();
    const selected = await selection(context);
    const input = {
      discovery: selected.discovery,
      selectionApproval: selected.selectionApproval,
      repoRoot: context.prepared.repoRoot,
      artifactsRoot: join(context.root, "verified-assets"),
      inspection: {
        allowlist: ["README.md"],
        confirmedByAlias: "fixture-owner",
        useCaseAlias: "document-review",
      },
      recipe: structuredClone(context.prepared.recipe),
      mode: "EXTEND" as const,
    };
    context.ports.getApprovedRecord.mockImplementationOnce(async (ref) => {
      input.recipe.placements[0]!.targetPath = "unexpected/policy.json";
      return context.byRef.get(ref)!;
    });
    const prepared = await shape.prepareActivationWorkflow(
      input,
      context.ports,
    );
    expect(
      prepared.plan.actions.some(
        (action) => action.targetPath === "unexpected/policy.json",
      ),
    ).toBe(false);
    expect(
      prepared.plan.actions.some(
        (action) => action.targetPath === "document-review/policy.json",
      ),
    ).toBe(true);
  });

  it("snapshots exact activation input before asynchronous application", async () => {
    const context = await fixture();
    const { selected, prepared } = await preparation(context);
    const input = {
      repoRoot: context.prepared.repoRoot,
      plan: prepared.plan,
      recipe: prepared.recipe,
      selectedAssets: prepared.selectedAssets,
      artifactVerificationDigest: prepared.artifactVerificationDigest,
      discovery: selected.discovery,
      selectionApproval: selected.selectionApproval,
      planApproval: shape.approveBuilderPlan({
        approval: selected.selectionApproval,
        plan: prepared.plan,
        approvedByAlias: "fixture-owner",
        approvedAt: at,
        approvalMechanism: "TERMINAL_CONFIRMATION",
      }),
      confirm: true as const,
      activatedAt: at,
      actorAlias: "fixture-owner",
    };
    const pending = shape.activateWorkflow(input);
    input.actorAlias = "replacement-actor";
    await pending;
    const manifest = await shape.loadManifest(context.prepared.repoRoot);
    expect(manifest.entries.map(({ actorAlias }) => actorAlias)).toEqual([
      "fixture-owner",
    ]);
  });

  it("validates selection approval before fetching and rejects changed Registry digests", async () => {
    const context = await fixture();
    const selected = await selection(context);
    const input = {
      discovery: selected.discovery,
      selectionApproval: selected.selectionApproval,
      repoRoot: context.prepared.repoRoot,
      artifactsRoot: join(context.root, "verified-assets"),
      inspection: {
        allowlist: ["README.md"],
        confirmedByAlias: "fixture-owner",
        useCaseAlias: "document-review",
      },
      recipe: context.prepared.recipe,
      mode: "EXTEND" as const,
    };
    await expect(
      shape.prepareActivationWorkflow(
        {
          ...input,
          selectionApproval: {
            ...selected.selectionApproval,
            selectedAssetRefs: [context.rootRef],
          },
        },
        context.ports,
      ),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(context.ports.getArtifact).not.toHaveBeenCalled();
    const asset = { ...context.assets[0]! };
    asset.source = { ...asset.source, digest: shape.sha256Bytes("changed") };
    context.byRef.set(context.componentRef, {
      ...context.records[0]!,
      ...shape.serializeRegistryRecord(asset),
    });
    await expect(
      shape.prepareActivationWorkflow(input, context.ports),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(context.ports.getArtifact).not.toHaveBeenCalled();
  });

  it("validates any recipe produced by an installed trusted recipe transform", async () => {
    const context = await fixture();
    const selected = await selection(context);
    const transformRecipe = vi.fn(
      async () => ({ invalidRecipe: true }) as never,
    );
    await expect(
      shape.prepareActivationWorkflow(
        {
          discovery: selected.discovery,
          selectionApproval: selected.selectionApproval,
          repoRoot: context.prepared.repoRoot,
          artifactsRoot: join(context.root, "verified-assets"),
          inspection: {
            allowlist: ["README.md"],
            confirmedByAlias: "fixture-owner",
            useCaseAlias: "document-review",
          },
          recipe: context.prepared.recipe,
          mode: "EXTEND",
        },
        { ...context.ports, transformRecipe },
      ),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    expect(transformRecipe).toHaveBeenCalledTimes(1);
    await expect(
      readFile(join(context.prepared.repoRoot, "document-review/policy.json")),
    ).rejects.toThrow();
  });

  it("rejects artifact substitution before installing any customer files", async () => {
    const context = await fixture();
    const selected = await selection(context);
    context.ports.getArtifact.mockImplementationOnce(async (reference) => ({
      ...reference,
      bytes: new TextEncoder().encode("{}"),
    }));
    await expect(
      shape.prepareActivationWorkflow(
        {
          discovery: selected.discovery,
          selectionApproval: selected.selectionApproval,
          repoRoot: context.prepared.repoRoot,
          artifactsRoot: join(context.root, "verified-assets"),
          inspection: {
            allowlist: ["README.md"],
            confirmedByAlias: "fixture-owner",
            useCaseAlias: "document-review",
          },
          recipe: context.prepared.recipe,
          mode: "EXTEND",
        },
        context.ports,
      ),
    ).rejects.toMatchObject({ code: "E_DIGEST_MISMATCH" });
    await expect(
      readFile(join(context.prepared.repoRoot, "document-review/policy.json")),
    ).rejects.toThrow();
  });

  it("returns empty actual state for an absent activation without reading arbitrary paths", async () => {
    const context = await fixture();
    const inspected = await shape.inspectActivationWorkflow({
      repoRoot: context.prepared.repoRoot,
      planId: "not-installed",
    });
    expect(inspected.entries).toEqual([]);
    expect(inspected.decisionRecords).toEqual([]);
    expect(inspected.writtenFileCount).toBe(0);
    expect(inspected.stagedFileCount).toBe(0);
  });

  it("rejects request authority and force overrides before semantic work", async () => {
    const context = await fixture();
    for (const override of [
      { AWS_PROFILE: "borrowed-authority" },
      { credentials: { accessKeyId: "not-accepted" } },
      { force: { interactive: true, reason: "bypass immutable content" } },
      { executionMode: "INTERACTIVE" },
    ]) {
      await expect(
        shape.runWorkflowOperation("inspect-activation", {
          repoRoot: context.prepared.repoRoot,
          planId: "not-installed",
          ...override,
        } as never),
      ).rejects.toThrow();
    }
    await expect(
      shape.activateWorkflow({
        force: { interactive: true, reason: "bypass immutable content" },
      } as never),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    await expect(
      shape.activateWorkflow({ executionMode: "INTERACTIVE" } as never),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
  });

  it("rejects malformed top-level workflow fields with contract errors before service access", async () => {
    const context = await fixture();
    for (const input of [
      null,
      [],
      {},
      { repoRoot: null, planId: "not-installed" },
      { repoRoot: context.prepared.repoRoot, planId: [] },
    ]) {
      await expect(
        shape.runWorkflowOperation("inspect-activation", input as never),
      ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    }
    await expect(
      shape.runWorkflowOperation(
        "resolve-selection",
        {
          intent: null,
          offeredAssetRefs: [context.rootRef],
          rootAssetRef: context.rootRef,
        } as never,
        { ports: context.ports },
      ),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    expect(context.ports.getApprovedRecord).not.toHaveBeenCalled();
  });

  it("denies unknown contribution provenance and disclosure scope before source reads", async () => {
    const context = await fixture();
    const input = {
      repoRoot: context.prepared.repoRoot,
      candidateDir: "candidate",
      asset: context.assets[0]!,
      proposedVersion: "1.1.0",
      sourcePaths: ["README.md"],
      preparedAt: at,
      preparedByAlias: "fixture-owner",
      reproduction: "PARTNER_OWNED" as const,
      scope: "REUSABLE" as const,
    };
    await expect(
      shape.prepareContributionWorkflow({
        ...input,
        reproduction: "CUSTOMER_OWNED",
      } as never),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    await expect(
      shape.prepareContributionWorkflow({
        ...input,
        scope: "IMPLICIT_PERMISSION",
      } as never),
    ).rejects.toMatchObject({ code: "E_SCHEMA_INVALID" });
    await expect(
      readFile(join(context.prepared.repoRoot, "candidate/candidate.json")),
    ).rejects.toThrow();
  });
});

describe("delegated contribution workflows", () => {
  function contributionFixture() {
    const input = {
      packageDigest: shape.sha256Bytes("exact immutable contribution"),
      preview: { candidateAlias: "shared-policy", version: "1.1.0" },
    };
    const actualServiceResult = {
      recordId: "actual-record",
      status: "PENDING",
    };
    const ports = {
      readPackageDigest: vi.fn(async () => input.packageDigest),
      requestApproval: vi.fn(
        async (
          _request: Parameters<
            NonNullable<
              shape.ContributionWorkflowPorts<unknown>["requestApproval"]
            >
          >[0],
        ) => true,
      ),
      execute: vi.fn(async () => actualServiceResult),
    };
    return { input, ports, actualServiceResult };
  }

  it("delegates submission unchanged only after an explicit exact preview approval", async () => {
    const { input, ports, actualServiceResult } = contributionFixture();
    expect(await shape.submitContributionWorkflow(input, ports)).toBe(
      actualServiceResult,
    );
    expect(ports.readPackageDigest).toHaveBeenCalledTimes(2);
    expect(ports.requestApproval).toHaveBeenCalledWith({
      label: "SUBMIT_PARTNER_CONTRIBUTION",
      preview: input.preview,
      digest: shape.sha256Canonical({
        label: "SUBMIT_PARTNER_CONTRIBUTION",
        packageDigest: input.packageDigest,
        preview: input.preview,
      }),
    });
    expect(ports.execute).toHaveBeenCalledTimes(1);
  });

  it("rejects absent or declined trusted approval before a publication side effect", async () => {
    const { input, ports } = contributionFixture();
    await expect(
      shape.submitContributionWorkflow(input, {
        readPackageDigest: ports.readPackageDigest,
        execute: ports.execute,
      }),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    ports.requestApproval.mockResolvedValueOnce(false);
    await expect(
      shape.approveContributionWorkflow(input, ports),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(ports.execute).not.toHaveBeenCalled();
  });

  it("snapshots installed publication callbacks before awaiting operator approval", async () => {
    const { input, ports, actualServiceResult } = contributionFixture();
    const originalExecute = ports.execute;
    const replacementExecute = vi.fn(async () => ({
      recordId: "unreviewed-record",
      status: "APPROVED",
    }));
    ports.requestApproval.mockImplementationOnce(async () => {
      ports.execute = replacementExecute;
      return true;
    });
    expect(await shape.submitContributionWorkflow(input, ports)).toBe(
      actualServiceResult,
    );
    expect(originalExecute).toHaveBeenCalledTimes(1);
    expect(replacementExecute).not.toHaveBeenCalled();
  });

  it("rejects package or request-preview changes while awaiting approval", async () => {
    const { input, ports } = contributionFixture();
    ports.requestApproval.mockImplementationOnce(async () => {
      input.preview.version = "9.9.9";
      return true;
    });
    await expect(
      shape.submitContributionWorkflow(input, ports),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(ports.execute).not.toHaveBeenCalled();
  });

  it("rejects replacement of the package digest or displayed preview during approval", async () => {
    const { input, ports } = contributionFixture();
    ports.requestApproval.mockImplementationOnce(async () => {
      input.packageDigest = shape.sha256Bytes("replacement package");
      return true;
    });
    await expect(
      shape.approveContributionWorkflow(input, ports),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(ports.execute).not.toHaveBeenCalled();
    const second = contributionFixture();
    second.ports.requestApproval.mockImplementationOnce(async (request) => {
      (request.preview as { version: string }).version = "9.9.9";
      return true;
    });
    await expect(
      shape.submitContributionWorkflow(second.input, second.ports),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(second.ports.execute).not.toHaveBeenCalled();
  });

  it("rejects changed bytes after approval before delegating a Registry mutation", async () => {
    const { input, ports } = contributionFixture();
    ports.readPackageDigest
      .mockResolvedValueOnce(input.packageDigest)
      .mockResolvedValueOnce(shape.sha256Bytes("substituted contribution"));
    await expect(
      shape.approveContributionWorkflow(input, ports),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
    expect(ports.execute).not.toHaveBeenCalled();
  });

  it("reviews actual service state without approval or manufactured status", async () => {
    const { input, ports, actualServiceResult } = contributionFixture();
    expect(await shape.reviewContributionWorkflow(input, ports)).toBe(
      actualServiceResult,
    );
    expect(ports.requestApproval).not.toHaveBeenCalled();
  });

  it("dispatches maintained workflow contracts and fails closed without trusted ports", async () => {
    expect(shape.workflowOperations.map(({ operation }) => operation)).toEqual([
      "resolve-selection",
      "prepare-activation",
      "activate",
      "inspect-activation",
      "verify",
      "prepare-contribution",
      "submit-contribution",
      "review-contribution",
      "approve-contribution",
    ]);
    const { input, ports, actualServiceResult } = contributionFixture();
    expect(
      await shape.runWorkflowOperation("review-contribution", input, {
        publicationPorts: ports,
      }),
    ).toBe(actualServiceResult);
    await expect(
      shape.runWorkflowOperation("submit-contribution", input),
    ).rejects.toMatchObject({ code: "E_CONFLICT" });
  });
});
