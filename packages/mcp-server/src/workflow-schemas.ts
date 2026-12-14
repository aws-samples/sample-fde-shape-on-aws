import { z } from "zod";

import {
  applyInputSchema,
  builderDiscoverySchema,
  builderIntentSchema,
  builderSelectionSchema,
  inspectInputSchema,
  promoteInputSchema,
  recipeSchema,
  verifiedProofInputSchema,
} from "./schemas.js";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const exactRef = z
  .string()
  .regex(/^[a-z][a-z0-9.-]+@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
const publication = z
  .object({
    packageDigest: digest.describe(
      "Digest of the unchanged prepared contribution package.",
    ),
    preview: z
      .record(z.string(), z.unknown())
      .describe(
        "Customer-safe exact contribution preview. The installed adapter independently binds its package and Registry record.",
      ),
  })
  .strict();

export const workflowInputSchemas = {
  "resolve-selection": z
    .object({
      intent: builderIntentSchema,
      offeredAssetRefs: z
        .array(exactRef)
        .min(1)
        .max(1000)
        .describe(
          "Exact approved versions offered by the actual Agent Registry discovery tool.",
        ),
      rootAssetRef: exactRef.describe(
        "Chosen root from the offered versions; SHAPE does not rank or search.",
      ),
    })
    .strict(),
  "prepare-activation": z
    .object({
      discovery: builderDiscoverySchema,
      selectionApproval: builderSelectionSchema,
      repoRoot: z.string().min(1),
      artifactsRoot: z
        .string()
        .min(1)
        .describe(
          "Destination for verified immutable bundles inside the host-authorized customer workspace.",
        ),
      inspection: inspectInputSchema.omit({ repoRoot: true }),
      recipe: recipeSchema.optional(),
      recipeSource: z
        .object({
          assetRef: exactRef,
          path: z
            .string()
            .min(1)
            .describe(
              "Relative recipe path inside an approved verified bundle.",
            ),
        })
        .strict()
        .optional(),
      assetTemplatePaths: z.record(z.string(), z.string()).optional(),
      mode: z.enum(["BOOTSTRAP", "EXTEND", "ADAPT"]),
      inputs: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
  activate: applyInputSchema
    .extend({ artifactVerificationDigest: digest })
    .strict(),
  "inspect-activation": z
    .object({
      repoRoot: z.string().min(1),
      planId: z.string().min(1),
    })
    .strict(),
  verify: verifiedProofInputSchema,
  "prepare-contribution": promoteInputSchema,
  "submit-contribution": publication,
  "review-contribution": publication,
  "approve-contribution": publication,
} as const;
