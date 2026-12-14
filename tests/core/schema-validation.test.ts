import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { loadShapeSchemas } from "../../packages/core/dist/schema/index.js";

async function writeSchema(
  directory: string,
  name: string,
  schema: object,
): Promise<void> {
  await writeFile(
    join(directory, name),
    `${JSON.stringify(schema, null, 2)}\n`,
  );
}

describe("SHAPE schema loader", () => {
  it("loads every shape.*.json schema in strict AJV 2020 mode", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-contracts-"));
    await mkdir(directory, { recursive: true });
    await writeSchema(directory, "shape.example.v1.json", {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "shape.example.v1",
      type: "object",
      additionalProperties: false,
      required: ["schemaVersion", "name"],
      properties: {
        schemaVersion: { const: "shape.example.v1" },
        name: { type: "string", minLength: 3 },
      },
    });

    const schemas = await loadShapeSchemas(directory);
    expect(schemas.names).toEqual(["shape.example.v1.json"]);
    expect(
      schemas.validate("shape.example.v1", {
        schemaVersion: "shape.example.v1",
        name: "neutral",
      }),
    ).toEqual({
      valid: true,
      value: {
        schemaVersion: "shape.example.v1",
        name: "neutral",
      },
      diagnostics: [],
    });
  });

  it("returns stable, value-free diagnostics", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-contracts-"));
    await writeSchema(directory, "shape.example.v1.json", {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "shape.example.v1",
      type: "object",
      additionalProperties: false,
      required: ["count", "name"],
      properties: {
        count: { type: "integer", minimum: 1 },
        name: { type: "string", minLength: 3 },
      },
    });

    const schemas = await loadShapeSchemas(directory);
    const first = schemas.validate("shape.example.v1.json", {
      count: 0,
      name: "x",
      confidentialValue: "must-not-appear",
    });
    const second = schemas.validate("shape.example.v1", {
      count: 0,
      name: "x",
      confidentialValue: "must-not-appear",
    });

    expect(first).toEqual(second);
    expect(first.valid).toBe(false);
    expect(first.diagnostics.map((entry) => entry.keyword)).toEqual([
      "additionalProperties",
      "minimum",
      "minLength",
    ]);
    expect(JSON.stringify(first.diagnostics)).not.toContain("must-not-appear");
  });

  it("fails when strict schema compilation finds an unknown keyword", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-contracts-"));
    await writeSchema(directory, "shape.invalid.v1.json", {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      unknownKeyword: true,
    });
    await expect(loadShapeSchemas(directory)).rejects.toThrow(
      /unknown keyword/,
    );
  });

  it("rejects empty contract directories and unknown schema names", async () => {
    const emptyDirectory = await mkdtemp(join(tmpdir(), "shape-contracts-"));
    await expect(loadShapeSchemas(emptyDirectory)).rejects.toThrow(
      /No contracts\/shape\.\*\.json schemas found/,
    );

    const directory = await mkdtemp(join(tmpdir(), "shape-contracts-"));
    await writeSchema(directory, "shape.example.v1.json", {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "null",
    });
    const schemas = await loadShapeSchemas(directory);
    expect(() => schemas.validate("shape.missing.v1", null)).toThrow(
      "Unknown SHAPE schema: shape.missing.v1",
    );
  });
});
