import { fileURLToPath } from "node:url";
import { ShapeError } from "../errors.js";
import { loadShapeSchemas } from "./index.js";

let schemas: ReturnType<typeof loadShapeSchemas> | undefined;
export async function assertRuntimeSchema(
  schema: string,
  value: unknown,
): Promise<void> {
  schemas ??= loadShapeSchemas(
    fileURLToPath(new URL("../../../../contracts", import.meta.url)),
  );
  const result = (await schemas).validate(schema, value);
  if (!result.valid)
    throw new ShapeError("E_SCHEMA_INVALID", `${schema} validation failed.`, {
      diagnostics: result.diagnostics,
    });
}
