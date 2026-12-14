export type ShapeErrorCode =
  | "E_ALREADY_EXISTS"
  | "E_BOUNDARY_VIOLATION"
  | "E_CHANGELOG_HEAD_MISMATCH"
  | "E_COMMUNITY_REQUIRES_EXPLICIT_SELECTION"
  | "E_CONFLICT"
  | "E_CUSTOMER_SPECIFIC"
  | "E_DESCRIPTION_LENGTH"
  | "E_DIGEST_MISMATCH"
  | "E_ENVELOPE_TOO_LARGE"
  | "E_FORCE_NOT_INTERACTIVE"
  | "E_FORCE_REASON_REQUIRED"
  | "E_GATED_WITHOUT_BASELINE"
  | "E_INVALID_PATH"
  | "E_MANIFEST_REQUIRED"
  | "E_MUTABLE_SOURCE"
  | "E_NO_LIMITATIONS"
  | "E_NOT_ACTIVATED"
  | "E_PACKAGE_EXPIRED"
  | "E_PACKAGE_NOT_YET_VALID"
  | "E_RESOURCE_LIMIT"
  | "E_SCHEMA_INVALID"
  | "E_SIGNATURE_INVALID"
  | "E_UNSAFE_PROMOTION";

export class ShapeError extends Error {
  readonly code: ShapeErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: ShapeErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "ShapeError";
    this.code = code;
    this.details = details;
  }
}
