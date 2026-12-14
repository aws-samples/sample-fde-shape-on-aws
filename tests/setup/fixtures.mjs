export function connection(repositoryRoot, overrides = {}) {
  return {
    schemaVersion: "shape.connection.v1",
    mode: "customer",
    repositoryRoot,
    region: "us-west-2",
    registryId: "synthetic-registry",
    registryOwnerAccount: "111111111111",
    expectedAccount: "222222222222",
    catalogProfile: "synthetic-customer-reader",
    capabilities: ["browse"],
    artifactBucket: "synthetic-partner-assets",
    artifactPrefix: "artifacts/approved/",
    artifactReaderRoleArn: "arn:aws:iam::111111111111:role/ArtifactReader",
    artifactReaderExternalId: "synthetic-external-id",
    ...overrides,
  };
}
