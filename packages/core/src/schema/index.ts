import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import Ajv2020Module, {
  type AnySchemaObject,
  type ErrorObject,
  type ValidateFunction,
} from "ajv/dist/2020.js";
import type { Options } from "ajv";

export interface SchemaDiagnostic {
  readonly instancePath: string;
  readonly schemaPath: string;
  readonly keyword: string;
  readonly message: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface SchemaValidationResult<T = unknown> {
  readonly valid: boolean;
  readonly value?: T;
  readonly diagnostics: readonly SchemaDiagnostic[];
}

export interface LoadedShapeSchemas {
  readonly directory: string;
  readonly names: readonly string[];
  validate<T = unknown>(
    schemaNameOrId: string,
    value: unknown,
  ): SchemaValidationResult<T>;
}

type Ajv2020Constructor = new (options?: Options) => {
  addFormat(
    name: string,
    format: RegExp | ((value: string) => boolean),
  ): unknown;
  addSchema(schema: AnySchemaObject, key?: string): unknown;
  compile(schema: AnySchemaObject): ValidateFunction;
  getSchema(key: string): ValidateFunction | undefined;
};

const Ajv2020 = Ajv2020Module as unknown as Ajv2020Constructor;

// Source and compiled workspace modules have the same depth. Resolve from the
// installed module (including npm links), never from a customer's working tree.
const DEFAULT_CONTRACTS_DIRECTORY = resolve(
  fileURLToPath(new URL("../../../../contracts/", import.meta.url)),
);

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, stableValue(entry)]),
    );
  }
  return value;
}

function stableDiagnostics(
  errors: readonly ErrorObject[] | null | undefined,
): readonly SchemaDiagnostic[] {
  return (errors ?? [])
    .map((error) => ({
      instancePath: error.instancePath,
      schemaPath: error.schemaPath,
      keyword: error.keyword,
      message: error.message ?? "Schema validation failed",
      params: stableValue(error.params) as Readonly<Record<string, unknown>>,
    }))
    .sort((left, right) => {
      const leftKey = `${left.instancePath}\u0000${left.schemaPath}\u0000${left.keyword}\u0000${left.message}`;
      const rightKey = `${right.instancePath}\u0000${right.schemaPath}\u0000${right.keyword}\u0000${right.message}`;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
}

function schemaAliases(
  fileName: string,
  schema: AnySchemaObject,
): readonly string[] {
  const aliases = new Set([fileName, fileName.replace(/\.json$/, "")]);
  if (typeof schema.$id === "string" && schema.$id.length > 0) {
    aliases.add(schema.$id);
  }
  const schemaVersion = schema["properties"]?.["schemaVersion"]?.["const"];
  if (typeof schemaVersion === "string" && schemaVersion.length > 0) {
    aliases.add(schemaVersion);
  }
  return [...aliases];
}

function resolveValidator(
  validators: ReadonlyMap<string, ValidateFunction>,
  schemaNameOrId: string,
): ValidateFunction {
  const validator = validators.get(schemaNameOrId);
  if (!validator) {
    throw new Error(`Unknown SHAPE schema: ${schemaNameOrId}`);
  }
  return validator;
}

export async function loadShapeSchemas(
  contractsDirectory = DEFAULT_CONTRACTS_DIRECTORY,
): Promise<LoadedShapeSchemas> {
  const fileNames = (await readdir(contractsDirectory))
    .filter((name) => /^shape\..+\.json$/.test(name))
    .sort();

  if (fileNames.length === 0) {
    throw new Error(
      `No contracts/shape.*.json schemas found in ${contractsDirectory}`,
    );
  }

  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
  });
  ajv.addFormat("date", /^\d{4}-\d{2}-\d{2}$/);
  ajv.addFormat(
    "date-time",
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  );
  ajv.addFormat(
    "uuid",
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  ajv.addFormat("uri", (value) => {
    try {
      return new URL(value).protocol.length > 1;
    } catch {
      return false;
    }
  });
  const validators = new Map<string, ValidateFunction>();
  const loadedSchemas: {
    readonly fileName: string;
    readonly schema: AnySchemaObject;
  }[] = [];

  for (const fileName of fileNames) {
    const source = await readFile(
      resolve(contractsDirectory, fileName),
      "utf8",
    );
    const parsed = JSON.parse(source) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new TypeError(`${fileName} must contain a JSON Schema object`);
    }
    const schema = parsed as AnySchemaObject;
    ajv.addSchema(schema, fileName);
    loadedSchemas.push({ fileName, schema });
  }

  for (const { fileName, schema } of loadedSchemas) {
    const validator = ajv.getSchema(fileName) ?? ajv.compile(schema);
    for (const alias of schemaAliases(fileName, schema)) {
      const existing = validators.get(alias);
      if (existing && existing !== validator) {
        throw new Error(`Duplicate SHAPE schema alias: ${alias}`);
      }
      validators.set(alias, validator);
    }
  }

  return {
    directory: contractsDirectory,
    names: fileNames,
    validate<T = unknown>(
      schemaNameOrId: string,
      value: unknown,
    ): SchemaValidationResult<T> {
      const validator = resolveValidator(validators, schemaNameOrId);
      if (validator(value)) {
        return { valid: true, value: value as T, diagnostics: [] };
      }
      return {
        valid: false,
        diagnostics: stableDiagnostics(validator.errors),
      };
    },
  };
}
