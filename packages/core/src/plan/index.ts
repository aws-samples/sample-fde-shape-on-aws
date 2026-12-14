import { existsSync } from "node:fs";

import { assetRef, validateAssetSemantics } from "../asset/index.js";
import { canonicalizeJson } from "../canonical/index.js";
import { sha256Canonical, sha256File } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { UUID_NAMESPACE_URL, uuidV5 } from "../ids/index.js";
import { resolveInsideWithoutSymlinks } from "../paths.js";
import type {
  ActivationAction,
  ActivationMode,
  ActivationPlan,
  ActivationRecipe,
  CustomerBaseline,
  SelectedAsset,
} from "../types/index.js";

export interface PlanActivationOptions {
  repoRoot: string;
  baseline: CustomerBaseline;
  selectedAssets: SelectedAsset[];
  recipe: ActivationRecipe;
  mode: ActivationMode;
  inputs?: Record<string, string>;
}

export function recipeRef(
  recipe: Pick<ActivationRecipe, "recipeId" | "version">,
): string {
  return `${recipe.recipeId}@${recipe.version}`;
}

export function assertActivationPlanIntegrity(plan: ActivationPlan): void {
  const { planId, ...deterministicBody } = plan;
  const expected = uuidV5(
    canonicalizeJson(deterministicBody),
    UUID_NAMESPACE_URL,
  );
  if (planId !== expected) {
    throw new ShapeError(
      "E_CONFLICT",
      "The activation plan ID does not identify its canonical plan body.",
    );
  }
}

function stableAlias(prefix: string, value: unknown): string {
  return `${prefix}-${sha256Canonical(value).slice(7, 19)}`;
}

function sortActions(actions: ActivationAction[]): ActivationAction[] {
  return actions.sort(
    (left, right) =>
      left.targetPath.localeCompare(right.targetPath) ||
      left.assetRef.localeCompare(right.assetRef) ||
      left.actionId.localeCompare(right.actionId),
  );
}

async function planPlacement(
  options: PlanActivationOptions,
  assets: ReadonlyMap<string, SelectedAsset>,
  placement: ActivationRecipe["placements"][number],
  missingInputs: string[],
): Promise<ActivationAction> {
  const selected = assets.get(placement.assetRef);
  if (!selected) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "The recipe placement references an asset that was not selected.",
      { assetRef: placement.assetRef },
    );
  }

  const sourceAbsolute = await resolveInsideWithoutSymlinks(
    selected.artifactRoot,
    placement.sourcePath,
    { allowMissing: true },
  );
  const targetAbsolute = await resolveInsideWithoutSymlinks(
    options.repoRoot,
    placement.targetPath,
    { allowMissing: true },
  );
  let classification: ActivationAction["classification"];
  let rationale: string;
  let sourceDigest = selected.asset.source.digest;

  if (missingInputs.length > 0) {
    classification = "CUSTOMER_INPUT_REQUIRED";
    rationale = `Required customer-local inputs are missing: ${missingInputs.join(", ")}.`;
  } else if (!existsSync(sourceAbsolute)) {
    classification = "UNSUPPORTED";
    rationale =
      "The selected immutable artifact does not contain the declared source path.";
  } else {
    sourceDigest = await sha256File(sourceAbsolute);
    if (!existsSync(targetAbsolute)) {
      classification =
        placement.strategy === "REFERENCE"
          ? "CUSTOMER_INPUT_REQUIRED"
          : "ADD_NEW";
      rationale =
        placement.strategy === "REFERENCE"
          ? "The recipe references customer-owned content that is not present in the authorized scope."
          : "The authorized repository scope contains no file at the declared target path.";
    } else {
      const existingDigest = await sha256File(targetAbsolute);
      if (existingDigest === sourceDigest) {
        classification = "REUSE_EXISTING";
        rationale =
          "The customer repository already contains content with the same verified file digest.";
      } else if (
        placement.strategy === "CONFIGURE" ||
        placement.strategy === "MERGE_JSON" ||
        placement.strategy === "MERGE_YAML"
      ) {
        classification = "CONFIGURE_EXISTING";
        rationale =
          "The customer file exists and the recipe requires a staged, reviewed configuration change.";
      } else {
        classification = "REVIEW_CONFLICT";
        rationale =
          "The customer file exists with different content and cannot be overwritten.";
      }
    }
  }

  const actionBase = {
    classification,
    assetRef: placement.assetRef,
    sourcePath: placement.sourcePath,
    sourceDigest,
    targetPath: placement.targetPath,
    rationale,
    dependsOn: [] as string[],
  };
  return {
    actionId: stableAlias("action", actionBase),
    ...actionBase,
  };
}

export async function planActivation(
  options: PlanActivationOptions,
): Promise<ActivationPlan> {
  if (options.recipe.mode !== options.mode) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "The recipe mode does not match the requested activation mode.",
    );
  }

  const selected = new Map<string, SelectedAsset>();
  for (const entry of options.selectedAssets) {
    validateAssetSemantics(entry.asset);
    if (entry.asset.publicationState !== "PUBLISHED") {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Only published assets may be activated.",
        { publicationState: entry.asset.publicationState },
      );
    }
    const ref = assetRef(entry.asset);
    if (entry.asset.tier === "COMMUNITY" && !entry.explicitlySelected) {
      throw new ShapeError(
        "E_COMMUNITY_REQUIRES_EXPLICIT_SELECTION",
        "Community assets require explicit human selection.",
        { assetRef: ref },
      );
    }
    selected.set(ref, entry);
  }

  const componentRefs = new Set([
    options.recipe.blueprintRef,
    ...options.recipe.components.map((component) => component.assetRef),
  ]);
  if (!selected.has(options.recipe.blueprintRef)) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      "The activation recipe blueprint was not selected.",
      { assetRef: options.recipe.blueprintRef },
    );
  }
  for (const required of options.recipe.components.filter(
    (component) => component.required,
  )) {
    if (!selected.has(required.assetRef)) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "A required recipe component was not selected.",
        { assetRef: required.assetRef },
      );
    }
  }
  for (const ref of selected.keys()) {
    if (!componentRefs.has(ref)) {
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "A selected asset is not declared by the activation recipe.",
        { assetRef: ref },
      );
    }
  }

  const missingInputs = options.recipe.requiredInputs
    .filter((input) => input.required && !(input.key in (options.inputs ?? {})))
    .map((input) => input.key)
    .sort();
  const actions: ActivationAction[] = [];
  for (const placement of [...options.recipe.placements].sort(
    (left, right) =>
      left.targetPath.localeCompare(right.targetPath) ||
      left.assetRef.localeCompare(right.assetRef),
  )) {
    actions.push(
      await planPlacement(options, selected, placement, missingInputs),
    );
  }
  sortActions(actions);

  const unresolved = actions
    .filter(
      (action) =>
        action.classification === "CUSTOMER_INPUT_REQUIRED" ||
        action.classification === "REVIEW_CONFLICT" ||
        action.classification === "UNSUPPORTED",
    )
    .map((action) => ({
      questionId: stableAlias("question", {
        classification: action.classification,
        assetRef: action.assetRef,
        targetPath: action.targetPath,
      }),
      question: action.rationale,
      blocks: [action.assetRef],
    }));

  const deterministicBody = {
    schemaVersion: "shape.activation-plan.v1" as const,
    mode: options.mode,
    baselineRef: sha256Canonical(options.baseline),
    recipeRef: recipeRef(options.recipe),
    assetRefs: [...selected.keys()].sort(),
    dryRun: true as const,
    actions,
    handoffs: [...options.recipe.handoffs].sort(
      (left, right) =>
        left.tool.localeCompare(right.tool) ||
        left.operation.localeCompare(right.operation) ||
        left.workingDirectory.localeCompare(right.workingDirectory),
    ),
    unresolved,
  };

  return {
    planId: uuidV5(canonicalizeJson(deterministicBody), UUID_NAMESPACE_URL),
    ...deterministicBody,
  };
}
