import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { loadShapeSchemas } from "../../packages/core/dist/index.js";

const CASES = [
  [
    "shape.activation-manifest.v1",
    "activation-manifest",
    "activation-manifest-zero-revision",
  ],
  ["shape.activation-plan.v1", "activation-plan", "activation-plan-wall-clock"],
  [
    "shape.activation-recipe.v1",
    "activation-recipe",
    "activation-recipe-overwrite",
  ],
  ["shape.asset.v1", "asset", "asset-customer-data"],
  [
    "shape.customer-baseline.v1",
    "customer-baseline",
    "customer-baseline-hostname",
  ],
  ["shape.events.v1", "events", "events-customer-name"],
  [
    "shape.promotion-candidate.v1",
    "promotion-candidate",
    "promotion-candidate-customer-specific",
  ],
  [
    "shape.proof-attestation.v1",
    "proof-attestation",
    "proof-attestation-overridden-proven",
  ],
] as const;

async function example(
  validity: "invalid" | "valid",
  name: string,
): Promise<unknown> {
  return JSON.parse(
    await readFile(
      resolve("contracts", "examples", validity, `${name}.json`),
      "utf8",
    ),
  ) as unknown;
}

describe("published SHAPE contracts", () => {
  it("loads the historical contracts plus explicit adaptation and verified-proof contracts", async () => {
    const schemas = await loadShapeSchemas();
    expect(schemas.names).toEqual([
      "shape.activation-manifest.v1.json",
      "shape.activation-plan.v1.json",
      "shape.activation-recipe.v1.json",
      "shape.adaptation.v1.json",
      "shape.asset.v1.json",
      "shape.customer-baseline.v1.json",
      "shape.events.v1.json",
      "shape.promotion-candidate.v1.json",
      "shape.proof-attestation.v1.json",
      "shape.proof-attestation.v2.json",
    ]);
  });

  it.each(CASES)(
    "%s accepts its valid example and rejects its invalid example",
    async (schemaName, validName, invalidName) => {
      const schemas = await loadShapeSchemas();
      const valid = schemas.validate(
        schemaName,
        await example("valid", validName),
      );
      const invalid = schemas.validate(
        schemaName,
        await example("invalid", invalidName),
      );
      expect(valid.valid).toBe(true);
      expect(invalid.valid).toBe(false);
      expect(invalid.diagnostics.length).toBeGreaterThan(0);
    },
  );

  it("classifies every schema field description", async () => {
    const allowed =
      /^\[(?:PUBLIC|PARTNER-SAFE|PARTNER-CONFIDENTIAL|PARTNER-ASSET-REFERENCE|CUSTOMER-LOCAL|CUSTOMER-LOCAL-TEMPLATE)\]/;
    for (const [schemaName] of CASES) {
      const schema = JSON.parse(
        await readFile(resolve("contracts", `${schemaName}.json`), "utf8"),
      ) as unknown;
      const missing: string[] = [];

      function visit(value: unknown, path: string): void {
        if (Array.isArray(value)) {
          value.forEach((entry, index) => visit(entry, `${path}[${index}]`));
          return;
        }
        if (value === null || typeof value !== "object") return;
        const object = value as Record<string, unknown>;
        if (
          path.includes(".properties.") &&
          typeof object.description === "string" &&
          !allowed.test(object.description)
        ) {
          missing.push(path);
        }
        if (object.properties && typeof object.properties === "object") {
          for (const [key, entry] of Object.entries(
            object.properties as Record<string, unknown>,
          )) {
            const fieldPath = `${path}.properties.${key}`;
            if (
              entry !== null &&
              typeof entry === "object" &&
              !Array.isArray(entry)
            ) {
              const description = (entry as Record<string, unknown>)
                .description;
              if (
                typeof description !== "string" ||
                !allowed.test(description)
              ) {
                missing.push(fieldPath);
              }
            }
            visit(entry, fieldPath);
          }
        }
        for (const [key, entry] of Object.entries(object)) {
          if (key !== "properties") visit(entry, `${path}.${key}`);
        }
      }

      visit(schema, schemaName);
      expect([...new Set(missing)]).toEqual([]);
    }
  });
});
