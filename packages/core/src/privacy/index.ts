export type BoundaryIssueCode =
  | "E_ACCOUNT_IDENTIFIER"
  | "E_ARN"
  | "E_URL_OR_HOSTNAME"
  | "E_CREDENTIAL"
  | "E_FORBIDDEN_PARTNER_EVENT_KEY"
  | "E_UNSUPPORTED_VALUE"
  | "E_CYCLE";

export interface BoundaryIssue {
  readonly code: BoundaryIssueCode;
  readonly path: string;
  readonly message: string;
}

export interface BoundaryValidationOptions {
  readonly partnerEvent?: boolean;
  readonly forbiddenPartnerEventKeyPattern?: RegExp;
}

export interface BoundaryValidationResult {
  readonly valid: boolean;
  readonly issues: readonly BoundaryIssue[];
}

const ACCOUNT_ID_PATTERN = /(?<!\d)\d{12}(?!\d)/;
const ARN_PATTERN = /\barn:(?:aws|aws-cn|aws-us-gov):[^\s"'<>]+/i;
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/i;
const HOSTNAME_PATTERN =
  /(?<![a-z0-9-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|ai|dev|app|cloud|internal|local|amazonaws\.com)(?![a-z0-9-])/i;
const AWS_ACCESS_KEY_PATTERN = /\b(?:AKIA|ASIA|AIDA|AROA)[A-Z0-9]{16}\b/;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;
const CREDENTIAL_KEY_PATTERN =
  /^(?:access[-_]?key(?:[-_]?id)?|secret(?:[-_]?access)?[-_]?key|session[-_]?token|password|passwd|private[-_]?key|client[-_]?secret|api[-_]?key|credential)$/i;
const CREDENTIAL_VALUE_PATTERN =
  /(?:^|[\s,;])(?:password|passwd|secret|token|api[-_]?key|access[-_]?key)\s*[:=]\s*\S+/i;
const DEFAULT_FORBIDDEN_EVENT_KEY_PATTERN =
  /account|arn|endpoint|host|customer[-_]?name|prompt|trace/i;
const SHA256_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function keyPath(parent: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `${parent}.${key}`
    : `${parent}[${JSON.stringify(key)}]`;
}

function addIssue(
  issues: BoundaryIssue[],
  code: BoundaryIssueCode,
  path: string,
  message: string,
): void {
  issues.push({ code, path, message });
}

function validateString(
  value: string,
  path: string,
  issues: BoundaryIssue[],
): void {
  if (SHA256_DIGEST_PATTERN.test(value) || UUID_PATTERN.test(value)) {
    return;
  }
  if (ACCOUNT_ID_PATTERN.test(value)) {
    addIssue(
      issues,
      "E_ACCOUNT_IDENTIFIER",
      path,
      "A 12-digit account-like identifier is not allowed",
    );
  }
  if (ARN_PATTERN.test(value)) {
    addIssue(issues, "E_ARN", path, "An ARN is not allowed");
  }
  if (URL_PATTERN.test(value) || HOSTNAME_PATTERN.test(value)) {
    addIssue(
      issues,
      "E_URL_OR_HOSTNAME",
      path,
      "A URL or hostname is not allowed",
    );
  }
  if (
    AWS_ACCESS_KEY_PATTERN.test(value) ||
    PRIVATE_KEY_PATTERN.test(value) ||
    CREDENTIAL_VALUE_PATTERN.test(value)
  ) {
    addIssue(
      issues,
      "E_CREDENTIAL",
      path,
      "A credential-like key or value is not allowed",
    );
  }
}

/**
 * Inspects a value without including inspected values in errors or logs.
 */
export function validateBoundary(
  value: unknown,
  options: BoundaryValidationOptions = {},
): BoundaryValidationResult {
  const issues: BoundaryIssue[] = [];
  const ancestors = new Set<object>();
  const forbiddenKeyPattern =
    options.forbiddenPartnerEventKeyPattern ??
    DEFAULT_FORBIDDEN_EVENT_KEY_PATTERN;

  function visit(current: unknown, path: string, key?: string): void {
    if (current === null) {
      return;
    }

    if (typeof current === "string") {
      validateString(current, path, issues);
      return;
    }
    if (
      typeof current === "undefined" ||
      typeof current === "function" ||
      typeof current === "symbol" ||
      typeof current === "bigint"
    ) {
      addIssue(
        issues,
        "E_UNSUPPORTED_VALUE",
        path,
        "The value is not supported by the privacy boundary",
      );
      return;
    }
    if (typeof current !== "object") {
      return;
    }
    if (ancestors.has(current)) {
      addIssue(issues, "E_CYCLE", path, "A cyclic value is not supported");
      return;
    }

    ancestors.add(current);
    try {
      if (Array.isArray(current)) {
        current.forEach((entry, index) => visit(entry, `${path}[${index}]`));
        return;
      }

      for (const [entryKey, entryValue] of Object.entries(
        current as Record<string, unknown>,
      )) {
        const entryPath = keyPath(path, entryKey);
        if (CREDENTIAL_KEY_PATTERN.test(entryKey)) {
          addIssue(
            issues,
            "E_CREDENTIAL",
            entryPath,
            "A credential-like key or value is not allowed",
          );
        }
        if (options.partnerEvent && forbiddenKeyPattern.test(entryKey)) {
          addIssue(
            issues,
            "E_FORBIDDEN_PARTNER_EVENT_KEY",
            entryPath,
            "The key is not allowed in a partner-side event",
          );
        }
        visit(entryValue, entryPath, entryKey);
      }
    } finally {
      ancestors.delete(current);
    }
  }

  visit(value, "$");
  return { valid: issues.length === 0, issues };
}

export function assertBoundary(
  value: unknown,
  options: BoundaryValidationOptions = {},
): void {
  const result = validateBoundary(value, options);
  if (!result.valid) {
    const summary = result.issues
      .map((issue) => `${issue.code} at ${issue.path}`)
      .join("; ");
    throw new Error(`Privacy boundary validation failed: ${summary}`);
  }
}

/**
 * Rejects credential-like keys and values while allowing customer-local
 * references that are valid inputs but are not permitted in partner payloads.
 */
export function assertNoCredentials(value: unknown): void {
  const issues = validateBoundary(value).issues.filter(
    (issue) => issue.code === "E_CREDENTIAL",
  );
  if (issues.length > 0) {
    const summary = issues
      .map((issue) => `${issue.code} at ${issue.path}`)
      .join("; ");
    throw new Error(`Credential boundary validation failed: ${summary}`);
  }
}
