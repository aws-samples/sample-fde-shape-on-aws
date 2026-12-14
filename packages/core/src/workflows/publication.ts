import { sha256Canonical, assertSha256Digest } from "../digest/index.js";
import { ShapeError } from "../errors.js";
import { assertBoundary } from "../privacy/index.js";
import type { JsonValue } from "../types/index.js";
import { assertWorkflowRequest } from "./dispatch.js";

export interface ContributionWorkflowInput {
  /** Content binding of the exact package already prepared for review. */
  packageDigest: string;
  preview: JsonValue;
}

/** Ports are explicitly installed trusted host adapters, never operations supplied by an MCP request. */
export interface ContributionWorkflowPorts<Result> {
  readPackageDigest(): Promise<string>;
  requestApproval?(input: {
    label: string;
    preview: JsonValue;
    digest: string;
  }): Promise<boolean>;
  /** Delegate submission/review/approval to Agent Registry; returned service status is not manufactured here. */
  execute(): Promise<Result>;
}

function snapshotPorts<Result>(
  ports: ContributionWorkflowPorts<Result>,
): ContributionWorkflowPorts<Result> {
  if (
    typeof ports.readPackageDigest !== "function" ||
    typeof ports.execute !== "function"
  )
    throw new ShapeError(
      "E_CONFLICT",
      "Contribution workflow requires installed package and Registry callbacks.",
    );
  return Object.freeze({
    readPackageDigest: ports.readPackageDigest.bind(ports),
    execute: ports.execute.bind(ports),
    ...(typeof ports.requestApproval === "function"
      ? { requestApproval: ports.requestApproval.bind(ports) }
      : {}),
  });
}

async function assertPackageBound<Result>(
  input: ContributionWorkflowInput,
  ports: ContributionWorkflowPorts<Result>,
): Promise<void> {
  assertSha256Digest(input.packageDigest);
  assertBoundary(input.preview);
  if ((await ports.readPackageDigest()) !== input.packageDigest)
    throw new ShapeError(
      "E_CONFLICT",
      "Contribution package changed since its exact preview was prepared.",
    );
}

async function approvedOperation<Result>(
  label: string,
  input: ContributionWorkflowInput,
  ports: ContributionWorkflowPorts<Result>,
): Promise<Result> {
  ports = snapshotPorts(ports);
  const boundInput = structuredClone(input);
  const inputDigest = sha256Canonical(boundInput);
  await assertPackageBound(input, ports);
  if (sha256Canonical(input) !== inputDigest)
    throw new ShapeError(
      "E_CONFLICT",
      "Contribution request changed while its package was verified.",
    );
  if (typeof ports.requestApproval !== "function")
    throw new ShapeError(
      "E_CONFLICT",
      "Publication workflow requires a trusted explicit approval handler.",
    );
  const preview = structuredClone(boundInput.preview);
  const digest = sha256Canonical({
    label,
    packageDigest: boundInput.packageDigest,
    preview,
  });
  if ((await ports.requestApproval({ label, preview, digest })) !== true)
    throw new ShapeError(
      "E_CONFLICT",
      "The operator did not approve the exact contribution operation.",
    );
  if (
    sha256Canonical(input) !== inputDigest ||
    sha256Canonical({
      label,
      packageDigest: boundInput.packageDigest,
      preview,
    }) !== digest
  )
    throw new ShapeError(
      "E_CONFLICT",
      "Contribution preview changed during approval.",
    );
  await assertPackageBound(boundInput, ports);
  if (sha256Canonical(input) !== inputDigest)
    throw new ShapeError(
      "E_CONFLICT",
      "Contribution request changed before Registry delegation.",
    );
  return ports.execute();
}

/** Publish approved immutable bytes and submit through the actual Registry publisher adapter. No curator approval. */
export function submitContributionWorkflow<Result>(
  input: ContributionWorkflowInput,
  ports: ContributionWorkflowPorts<Result>,
): Promise<Result> {
  assertWorkflowRequest("submit-contribution", input);
  return approvedOperation("SUBMIT_PARTNER_CONTRIBUTION", input, ports);
}

/** Review actual Registry state and immutable bytes through curator-authorized adapters. No state mutation. */
export async function reviewContributionWorkflow<Result>(
  input: ContributionWorkflowInput,
  ports: ContributionWorkflowPorts<Result>,
): Promise<Result> {
  assertWorkflowRequest("review-contribution", input);
  ports = snapshotPorts(ports);
  const inputDigest = sha256Canonical(input);
  await assertPackageBound(input, ports);
  if (sha256Canonical(input) !== inputDigest)
    throw new ShapeError(
      "E_CONFLICT",
      "Contribution request changed while its package was verified.",
    );
  return ports.execute();
}

/** After exact review approval, delegate the state transition to Agent Registry's curator adapter. */
export function approveContributionWorkflow<Result>(
  input: ContributionWorkflowInput,
  ports: ContributionWorkflowPorts<Result>,
): Promise<Result> {
  assertWorkflowRequest("approve-contribution", input);
  return approvedOperation("APPROVE_PARTNER_CONTRIBUTION", input, ports);
}
