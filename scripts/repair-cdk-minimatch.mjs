import { repairCdkBundle } from "./lib/cdk-bundle-remediation.mjs";

const receipt = await repairCdkBundle();
console.log(
  JSON.stringify(
    {
      schemaVersion: "shape.cdk-bundle-remediation.v1",
      ...receipt,
      scope: "Repository-owned installed build dependency only.",
      originalNpmAuditFindingRetained: true,
    },
    null,
    2,
  ),
);
