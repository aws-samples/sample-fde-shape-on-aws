import { ShapeError } from "../errors.js";

type BuiltinRuntimeTargetId = "AGENTCORE_MANAGED_HARNESS" | "STRANDS_HARNESS";
export type RuntimeTargetId = BuiltinRuntimeTargetId | `com.${string}`;

export interface RuntimeTargetContract {
  readonly target: RuntimeTargetId;
  readonly assemblyOwner: "AWS_MANAGED" | "CUSTOMER_CODE";
  readonly assemblyMode: "CONFIGURATION_FIRST" | "CODE_FIRST";
  readonly nativeSurface: string;
  readonly shapeResponsibility: readonly [
    "VERIFY_ASSETS",
    "PREPARE_CUSTOMER_SOURCE",
    "RECORD_PROVENANCE",
  ];
  readonly nativeResponsibility: readonly string[];
}

const targets: Readonly<Record<BuiltinRuntimeTargetId, RuntimeTargetContract>> =
  {
    AGENTCORE_MANAGED_HARNESS: {
      target: "AGENTCORE_MANAGED_HARNESS",
      assemblyOwner: "AWS_MANAGED",
      assemblyMode: "CONFIGURATION_FIRST",
      nativeSurface: "AGENTCORE_TOOLKIT",
      shapeResponsibility: [
        "VERIFY_ASSETS",
        "PREPARE_CUSTOMER_SOURCE",
        "RECORD_PROVENANCE",
      ],
      nativeResponsibility: [
        "ASSEMBLE_AGENT",
        "PROVISION_RUNTIME",
        "OPERATE_RUNTIME",
      ],
    },
    STRANDS_HARNESS: {
      target: "STRANDS_HARNESS",
      assemblyOwner: "CUSTOMER_CODE",
      assemblyMode: "CODE_FIRST",
      nativeSurface: "STRANDS_AGENTS_SDK",
      shapeResponsibility: [
        "VERIFY_ASSETS",
        "PREPARE_CUSTOMER_SOURCE",
        "RECORD_PROVENANCE",
      ],
      nativeResponsibility: [
        "ASSEMBLE_AGENT",
        "DEFINE_AGENT_LOOP",
        "PACKAGE_FOR_DEPLOYMENT",
      ],
    },
  };

export function resolveRuntimeTarget(
  target: RuntimeTargetId,
  extensions: readonly RuntimeTargetContract[] = [],
): RuntimeTargetContract {
  const registered = new Map<string, RuntimeTargetContract>(
    Object.entries(targets),
  );
  for (const extension of extensions) {
    if (
      !/^com\.[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(extension.target) ||
      registered.has(extension.target) ||
      extension.shapeResponsibility.join(",") !==
        "VERIFY_ASSETS,PREPARE_CUSTOMER_SOURCE,RECORD_PROVENANCE"
    )
      throw new ShapeError(
        "E_SCHEMA_INVALID",
        "Runtime extensions require a unique namespaced target and preserve SHAPE's responsibilities.",
      );
    registered.set(extension.target, extension);
  }
  const resolved = registered.get(target);
  if (!resolved) {
    throw new ShapeError(
      "E_SCHEMA_INVALID",
      `Unsupported runtime target: ${String(target)}`,
    );
  }
  return resolved;
}
