import { mkdtemp, realpath, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  acceptSetupShare,
  checkAuditCapacity,
  deploySetupStack,
  deploymentPlan,
  environmentSession,
  principalCondition,
  provisionEnvironment,
  synthesizeSetupTemplates,
} from "../../integrations/setup/provision.mjs";
import {
  environmentConnections,
  guidedConfigure,
} from "../../integrations/setup/wizard.mjs";
import { validateConnection } from "../../integrations/setup/config.mjs";

const partner = {
  Account: "111111111111",
  UserId: "AROAABCDEFGHIJKLMNOPQ:session",
};
const customer = { Account: "222222222222", UserId: "AIDAABCDEFGHIJKLMNOPQ" };
function plan(overrides = {}) {
  return deploymentPlan(
    {
      environment: "test-starter",
      region: "us-west-2",
      deployment: "cross-account",
      partnerProfile: "partner-deployer",
      customerProfile: "customer-deployer",
      ...overrides,
    },
    partner,
    overrides.deployment === "single-account" ? partner : customer,
  );
}
function state() {
  return {
    plan: plan(),
    installationId: "a".repeat(36),
    externalId: "b".repeat(36),
    outputs: {},
  };
}
function owned(current, status = "CREATE_COMPLETE") {
  return {
    StackId: `arn:aws:cloudformation:us-west-2:111111111111:stack/${current.plan.partnerStack}/id`,
    StackStatus: status,
    Tags: [
      { Key: "shape:installation", Value: current.installationId },
      { Key: "shape:environment", Value: current.plan.environment },
    ],
    Outputs: [{ OutputKey: "RegistryId", OutputValue: "exact-registry" }],
  };
}

describe("guided setup planning and security boundaries", () => {
  it("requires distinct accounts for the cross-account label and rejects root identities", () => {
    expect(principalCondition(partner)).toBe("AROAABCDEFGHIJKLMNOPQ:*");
    expect(principalCondition(customer)).toBe("AIDAABCDEFGHIJKLMNOPQ");
    expect(() => principalCondition({ UserId: "111111111111" })).toThrow(
      "not root",
    );
    expect(() =>
      deploymentPlan(
        {
          environment: "starter",
          region: "us-west-2",
          deployment: "cross-account",
        },
        partner,
        partner,
      ),
    ).toThrow("different AWS accounts");
    expect(() => plan({ environment: "../unsafe" })).toThrow(
      "environment name",
    );
  });
  it("reuses private/versioned/encrypted infrastructure and narrows guided trust without creating a customer application", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-setup-synth-"));
    const templates = await synthesizeSetupTemplates(plan(), directory);
    const resources = Object.values(templates.partner.Resources);
    const registry = resources.find(
      ({ Type }) => Type === "AWS::AgentRegistry::Registry",
    );
    expect(registry.Properties.ApprovalConfiguration.AutoApprovalRules).toEqual(
      [],
    );
    for (const bucket of resources.filter(
      ({ Type }) => Type === "AWS::S3::Bucket",
    )) {
      expect(
        bucket.Properties.PublicAccessBlockConfiguration.BlockPublicPolicy,
      ).toBe(true);
      expect(bucket.Properties.VersioningConfiguration.Status).toBe("Enabled");
      expect(bucket.DeletionPolicy).toBe("Retain");
    }
    const reader = resources.find(
      ({ Properties }) => Properties?.RoleName === "shape-test-starter-reader",
    );
    expect(
      JSON.stringify(reader.Properties.AssumeRolePolicyDocument),
    ).toContain("AROAABCDEFGHIJKLMNOPQ:*");
    expect(templates.partner.Outputs.ConsumerShareArn.Condition).toBeDefined();
    const customerTypes = Object.values(templates.customer.Resources).map(
      ({ Type }) => Type,
    );
    expect(customerTypes.every((type) => type.startsWith("AWS::IAM::"))).toBe(
      true,
    );
    expect(JSON.stringify(templates.customer)).toContain(
      "AIDAABCDEFGHIJKLMNOPQ",
    );
    expect(
      Buffer.byteLength(JSON.stringify(templates.partner)),
    ).toBeLessThanOrEqual(51200);
  }, 15000);
  it("locks saved ownership, rejects drift and stores private state outside the workspace", async () => {
    const base = await realpath(
      await mkdtemp(join(tmpdir(), "shape-setup-state-")),
    );
    const workspace = await realpath(
      await mkdtemp(join(tmpdir(), "shape-setup-project-")),
    );
    const session = await environmentSession(plan(), workspace, { home: base });
    await session.save();
    await expect(
      environmentSession(plan(), workspace, { home: base }),
    ).rejects.toThrow();
    await session.close();
    const resumed = await environmentSession(plan(), workspace, { home: base });
    expect(resumed.state.installationId).toBe(session.state.installationId);
    await resumed.close();
    await expect(
      environmentSession(plan({ customerProfile: "different" }), workspace, {
        home: base,
      }),
    ).rejects.toThrow("different saved");
    await expect(
      environmentSession(plan(), base, { home: base }),
    ).rejects.toThrow("outside");
  });
  it("generates separate least-authority connections and valid final role profiles in both modes", () => {
    const current = state();
    current.outputs = {
      partner: {
        RegistryId: "registry",
        ArtifactBucketName: "shape-artifacts",
        ConsumerRoleArn: "arn:aws:iam::111111111111:role/reader",
        PortfolioArtifactReaderRoleArn:
          "arn:aws:iam::111111111111:role/artifacts",
        PublisherRoleArn: "arn:aws:iam::111111111111:role/publisher",
        CuratorRoleArn: "arn:aws:iam::111111111111:role/curator",
        CustomerArtifactReaderRoleArn:
          "arn:aws:iam::111111111111:role/customer-artifacts",
      },
      customer: {
        FdeWorkspaceRoleArn: "arn:aws:iam::222222222222:role/customer-reader",
      },
    };
    const config = environmentConnections(
      current,
      { partner: "/partner", customer: "/customer" },
      true,
    );
    expect(() => validateConnection(config.partner)).not.toThrow();
    expect(() => validateConnection(config.customer)).not.toThrow();
    expect(config.customer).not.toHaveProperty("publisherProfile");
    expect(config.customer.artifactPrefix).toBe(config.partner.artifactPrefix);
    expect(config.roleProfiles).toHaveLength(5);
    current.plan = plan({ deployment: "single-account" });
    const same = environmentConnections(current, {
      partner: "/partner",
      customer: "/customer",
    });
    expect(same.customer.expectedAccount).toBe(partner.Account);
    expect(same.customer.artifactReaderRoleArn).toBeUndefined();
    expect(same.roleProfiles).toHaveLength(4);
  });
});

describe("CloudFormation-owned deployment", () => {
  it("counts shadow trails before preparing any new AWS resources", async () => {
    const current = state();
    const cloudTrailClient = {
      send: vi.fn(async (command) => {
        expect(command.constructor.name).toBe("DescribeTrailsCommand");
        expect(command.input).toEqual({ includeShadowTrails: true });
        return {
          trailList: Array.from({ length: 5 }, (_, index) => ({
            TrailARN: `arn:aws:cloudtrail:${index === 4 ? "us-east-1" : "us-west-2"}:111111111111:trail/trail-${index}`,
          })),
        };
      }),
    };
    const client = {
      send: vi.fn(async (command) => {
        if (command.constructor.name === "DescribeStacksCommand")
          return { Stacks: [] };
        throw new Error("Quota failure must precede change-set creation");
      }),
    };
    await expect(
      deploySetupStack(
        { state: current, side: "partner", template: {}, parameters: {} },
        { client, cloudTrailClient },
      ),
    ).rejects.toThrow("including multi-Region trails");
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(cloudTrailClient.send).toHaveBeenCalledTimes(1);
  });
  it("requires a complete audit inventory and accepts an available trail slot", async () => {
    for (const response of [{}, { trailList: [{}] }])
      await expect(
        checkAuditCapacity(plan(), {
          cloudTrailClient: { send: async () => response },
        }),
      ).rejects.toThrow();
    await expect(
      checkAuditCapacity(plan(), {
        cloudTrailClient: {
          send: async () => ({
            trailList: [{ TrailARN: "existing" }, { TrailARN: "existing" }],
          }),
        },
      }),
    ).resolves.toBeUndefined();
  });
  it("refuses a foreign stack before preparing or executing any changes", async () => {
    const current = state();
    const client = {
      send: vi.fn(async () => ({ Stacks: [{ ...owned(current), Tags: [] }] })),
    };
    await expect(
      deploySetupStack(
        { state: current, side: "partner", template: {}, parameters: {} },
        { client },
      ),
    ).rejects.toThrow("not owned");
    expect(client.send).toHaveBeenCalledTimes(1);
  });
  it("does not execute a declined change set or any removal/replacement", async () => {
    for (const kind of ["declined", "removal", "replacement"]) {
      const current = state();
      const send = vi.fn(async (command) => {
        switch (command.constructor.name) {
          case "DescribeStacksCommand":
            return { Stacks: [owned(current)] };
          case "CreateChangeSetCommand":
            return { Id: "exact-change-set" };
          case "DescribeChangeSetCommand":
            return {
              Status: "CREATE_COMPLETE",
              Changes: [
                {
                  ResourceChange: {
                    Action: kind === "removal" ? "Remove" : "Modify",
                    Replacement:
                      kind === "replacement" ? "Conditional" : "False",
                  },
                },
              ],
            };
          default:
            throw new Error("Unexpected write");
        }
      });
      await expect(
        deploySetupStack(
          { state: current, side: "partner", template: {}, parameters: {} },
          { client: { send }, requestApproval: async () => false },
        ),
      ).rejects.toThrow(
        kind === "declined" ? "declined" : "removals or replacements",
      );
      expect(
        send.mock.calls.some(
          ([command]) => command.constructor.name === "ExecuteChangeSetCommand",
        ),
      ).toBe(false);
    }
  });
  it("preserves existing parameters and reviews the complete paginated change set before execution", async () => {
    const current = state();
    const stack = {
      ...owned(current),
      Parameters: [
        { ParameterKey: "RegistryName", ParameterValue: "previous" },
        { ParameterKey: "KeepThis", ParameterValue: "retained" },
      ],
    };
    const approvals = vi.fn(async ({ preview }) => {
      expect(preview.changes).toHaveLength(2);
      return true;
    });
    const client = {
      send: vi.fn(async (command) => {
        if (command.constructor.name === "DescribeStacksCommand")
          return { Stacks: [stack] };
        if (command.constructor.name === "CreateChangeSetCommand") {
          expect(command.input.Parameters).toContainEqual({
            ParameterKey: "KeepThis",
            UsePreviousValue: true,
          });
          return { Id: "exact" };
        }
        if (command.constructor.name === "DescribeChangeSetCommand")
          return {
            Status: "CREATE_COMPLETE",
            Changes: [
              {
                ResourceChange: {
                  Action: "Add",
                  LogicalResourceId: command.input.NextToken
                    ? "second"
                    : "first",
                },
              },
            ],
            ...(command.input.NextToken ? {} : { NextToken: "page-2" }),
          };
        if (command.constructor.name === "ExecuteChangeSetCommand") return {};
        throw new Error("Unexpected operation");
      }),
    };
    expect(
      await deploySetupStack(
        {
          state: current,
          side: "partner",
          template: {},
          parameters: { RegistryName: "new" },
        },
        { client, requestApproval: approvals },
      ),
    ).toEqual({ RegistryId: "exact-registry" });
    expect(approvals).toHaveBeenCalledTimes(1);
  });
  it("does not remove a completed customer share when resuming the base stage", async () => {
    const current = state();
    const client = { send: vi.fn(async () => ({ Stacks: [owned(current)] })) };
    await deploySetupStack(
      {
        state: current,
        side: "partner",
        template: {},
        parameters: {},
        baseOnly: true,
      },
      { client },
    );
    expect(client.send).toHaveBeenCalledTimes(1);
  });
  it("uses only the exact partner invitation and asks customer consent", async () => {
    const current = plan();
    const shareArn = "arn:aws:ram:us-west-2:111111111111:resource-share/exact";
    const client = {
      send: vi.fn(async (command) => {
        if (command.constructor.name === "AcceptResourceShareInvitationCommand")
          throw new Error("Declined invitation must not be accepted");
        return {
          resourceShareInvitations: [
            {
              resourceShareArn: shareArn,
              senderAccountId: current.partnerAccount,
              receiverAccountId: current.customerAccount,
              status: "PENDING",
              resourceShareInvitationArn: "exact-invitation",
            },
          ],
        };
      }),
    };
    await expect(
      acceptSetupShare(current, shareArn, {
        client,
        requestApproval: async () => false,
      }),
    ).rejects.toThrow("declined");
    expect(client.send).toHaveBeenCalledTimes(1);
    await expect(
      acceptSetupShare(
        current,
        shareArn.replace("111111111111", "333333333333"),
        { client },
      ),
    ).rejects.toThrow("invalid");
  });
  it("carries actual outputs forward in the partner, customer, share sequence", async () => {
    const current = state();
    const deploy = vi.fn(async ({ side, parameters }) =>
      side === "customer"
        ? { FdeWorkspaceRoleArn: "exact-customer-role" }
        : {
            RegistryId: "exact-registry",
            ConsumerShareArn: parameters.ConsumerSharePrincipal
              ? "exact-share"
              : undefined,
          },
    );
    const session = { state: current, save: vi.fn(async () => {}) };
    const acceptShare = vi.fn(async () => {});
    await provisionEnvironment(
      session,
      { partner: {}, customer: {} },
      {
        deploy,
        acceptShare,
        waitRegistry: async () => {},
      },
    );
    expect(deploy.mock.calls[1][0].parameters.PartnerRegistryId).toBe(
      "exact-registry",
    );
    expect(deploy.mock.calls[2][0].parameters.ArtifactReaderPrincipalArn).toBe(
      "exact-customer-role",
    );
    expect(acceptShare).toHaveBeenCalledWith(
      current.plan,
      "exact-share",
      expect.any(Object),
    );
  });
});

describe("first-run experience", () => {
  it("saves a useful plan without deployment, profiles, configuration or sample writes", async () => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), "shape-setup-plan-")),
    );
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "shape-setup-root-")),
    );
    const provision = vi.fn();
    const profiles = vi.fn();
    const configureExisting = vi.fn();
    const result = await guidedConfigure(
      {
        ...plan(),
        plan: true,
        workspace: root,
      },
      {
        ask: vi.fn(),
        identity: async ({ catalogProfile }) =>
          catalogProfile === "customer-deployer" ? customer : partner,
        session: (p, w) => environmentSession(p, w, { home }),
        synthesize: async () => ({ partner: { Resources: {} } }),
        provision,
        profiles,
        configureExisting,
      },
    );
    expect(result.awsWrites).toBe(false);
    expect(
      JSON.parse(await readFile(result.handoff)).templates.partner.Resources,
    ).toEqual({});
    expect(provision).not.toHaveBeenCalled();
    expect(profiles).not.toHaveBeenCalled();
    expect(configureExisting).not.toHaveBeenCalled();
  });
});
