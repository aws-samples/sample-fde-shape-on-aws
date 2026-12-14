import { createHash, randomUUID } from "node:crypto";
import { open, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { hostname } from "node:os";
import {
  CloudFormationClient,
  CreateChangeSetCommand,
  DescribeChangeSetCommand,
  DescribeStacksCommand,
  ExecuteChangeSetCommand,
} from "@aws-sdk/client-cloudformation";
import {
  CloudTrailClient,
  DescribeTrailsCommand,
} from "@aws-sdk/client-cloudtrail";
import {
  AcceptResourceShareInvitationCommand,
  GetResourceShareInvitationsCommand,
  RAMClient,
} from "@aws-sdk/client-ram";
import {
  AgentRegistryControlClient,
  GetRegistryCommand,
} from "@aws-sdk/client-agent-registry-control";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import {
  configHome,
  contained,
  privateDirectory,
  readJsonFile,
} from "./config.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const setupDigest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function principalCondition(identity) {
  if (
    !/^(?:AIDA[A-Z0-9]{12,}|AROA[A-Z0-9]{12,}:[^\x00-\x20\x7f]{1,128})$/.test(
      identity.UserId ?? "",
    )
  )
    throw new Error(
      "Use a signed-in IAM user or assumed role, not root or an unidentified principal.",
    );
  const id = identity.UserId.split(":")[0];
  return identity.UserId.includes(":") ? `${id}:*` : id;
}

export function deploymentPlan(options, partner, customer = partner) {
  const name = options.environment;
  if (
    !/^[a-z][a-z0-9-]{2,27}$/.test(name ?? "") ||
    !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(options.region ?? "")
  )
    throw new Error(
      "Use an environment name of 3–28 lowercase letters/digits/hyphens and an AWS Region.",
    );
  if (!["single-account", "cross-account"].includes(options.deployment))
    throw new Error("Choose single-account or cross-account deployment.");
  for (const identity of [partner, customer]) {
    if (!/^\d{12}$/.test(identity.Account ?? ""))
      throw new Error("AWS did not return a valid account identity.");
    principalCondition(identity);
  }
  if (
    options.deployment === "cross-account" &&
    partner.Account === customer.Account
  )
    throw new Error(
      "Cross-account setup requires two different AWS accounts. Choose single-account to evaluate in one account.",
    );
  const prefix = `shape-${name}`;
  return {
    schemaVersion: "shape.environment.v1",
    environment: name,
    deployment: options.deployment,
    region: options.region,
    partnerAccount: partner.Account,
    customerAccount: customer.Account,
    partnerProfile: options.partnerProfile,
    customerProfile:
      options.deployment === "cross-account"
        ? options.customerProfile
        : options.partnerProfile,
    partnerPrincipal: principalCondition(partner),
    customerPrincipal: principalCondition(customer),
    partnerStack: `${prefix}-partner`,
    customerStack: `${prefix}-customer`,
    registryName: `${prefix}-catalog`,
    rolePrefix: prefix,
    workspaceRoleName: `${prefix}-workspace-reader`,
    crossAccountArtifactRoleName: `${prefix}-customer-artifacts`,
    awsResources: [
      "Agent Registry with manual approval",
      "private, encrypted, versioned artifact/evidence storage and access logs",
      "separate reader, artifact-reader, publisher and curator roles",
      "KMS, CloudTrail audit, Glue catalog and Athena reporting",
      ...(options.deployment === "cross-account"
        ? ["customer reader role, partner RAM share and scoped artifact trust"]
        : []),
    ],
    chargeCategories: [
      "Registry usage",
      "S3 storage/requests",
      "KMS",
      "CloudTrail data events",
      "Athena queries if run",
    ],
    dataRetention:
      "Buckets and KMS keys are retained on stack deletion; setup never empties them.",
  };
}

export async function synthesizeSetupTemplates(plan, directory) {
  const { App } = await import("aws-cdk-lib");
  const { PartnerPortfolioStack } =
    await import("../../infra/partner/dist/partner-portfolio-stack.js");
  const { FdeWorkspaceAccessStack } =
    await import("../../infra/customer-fixture/dist/fde-workspace-access-stack.js");
  const app = new App({ autoSynth: false, outdir: directory });
  const partner = new PartnerPortfolioStack(app, "ShapePartnerPortfolio", {
    env: { account: plan.partnerAccount, region: plan.region },
    stackName: plan.partnerStack,
    operatorPrincipalId: plan.partnerPrincipal,
    roleNamePrefix: plan.rolePrefix,
  });
  const customer =
    plan.deployment === "cross-account"
      ? new FdeWorkspaceAccessStack(app, "CustomerFdeWorkspaceAccess", {
          env: { account: plan.customerAccount, region: plan.region },
          stackName: plan.customerStack,
          operatorPrincipalId: plan.customerPrincipal,
        })
      : undefined;
  const assembly = app.synth();
  const templates = {
    partner: assembly.getStackArtifact(partner.artifactId).template,
    ...(customer
      ? { customer: assembly.getStackArtifact(customer.artifactId).template }
      : {}),
  };
  for (const template of Object.values(templates))
    if (Buffer.byteLength(JSON.stringify(template)) > 51200)
      throw new Error(
        "The setup template exceeds CloudFormation's inline limit; use the advanced deployment path.",
      );
  return templates;
}

async function store(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
}

export async function environmentSession(plan, workspace, options = {}) {
  const home = await privateDirectory(options.home ?? configHome());
  if (contained(await realpath(workspace), home))
    throw new Error("Environment settings must be outside the project.");
  const directory = await privateDirectory(join(home, "environments"));
  const stem = `${plan.environment}-${plan.partnerAccount}-${plan.region}`;
  const path = join(directory, `${stem}.json`);
  const lockPath = `${path}.lock`;
  let lock;
  try {
    lock = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const owner = await readJsonFile(lockPath, { privateFile: true });
    if (
      owner.hostname !== hostname() ||
      !Number.isInteger(owner.pid) ||
      owner.pid < 1
    )
      throw new Error("The environment lock needs inspection before resuming.");
    try {
      process.kill(owner.pid, 0);
      throw new Error("This environment is already being configured.");
    } catch (running) {
      if (running.code !== "ESRCH") throw running;
    }
    await unlink(lockPath);
    lock = await open(lockPath, "wx", 0o600);
  }
  await lock.writeFile(
    JSON.stringify({ hostname: hostname(), pid: process.pid }),
  );
  try {
    const existing = await readJsonFile(path, { privateFile: true }).catch(
      (error) => {
        if (error.code !== "ENOENT") throw error;
      },
    );
    if (existing && setupDigest(existing.plan) !== setupDigest(plan))
      throw new Error(
        "This environment has different saved accounts, identities or settings. Use its original settings or a new environment name.",
      );
    const state = existing ?? {
      schemaVersion: "shape.environment-state.v1",
      installationId: randomUUID(),
      plan,
      externalId: randomUUID(),
      outputs: {},
    };
    if (
      !/^[a-f0-9-]{36}$/.test(state.installationId ?? "") ||
      !/^[a-f0-9-]{36}$/.test(state.externalId ?? "")
    )
      throw new Error("Invalid saved environment ownership.");
    return {
      state,
      path,
      directory,
      save: () => store(path, state),
      close: async () => {
        await lock.close();
        await unlink(lockPath);
      },
    };
  } catch (error) {
    await lock.close();
    await unlink(lockPath);
    throw error;
  }
}

function clientOptions(plan, profile) {
  return {
    region: plan.region,
    credentials: fromIni({ profile }),
    requestHandler: { connectionTimeout: 10000, requestTimeout: 30000 },
  };
}

async function existingStack(client, name) {
  try {
    const response = await client.send(
      new DescribeStacksCommand({ StackName: name }),
    );
    return response.Stacks?.[0];
  } catch (error) {
    if (
      error.name === "ValidationError" &&
      /does not exist/.test(error.message)
    )
      return undefined;
    throw error;
  }
}

export async function checkAuditCapacity(plan, dependencies = {}) {
  const client =
    dependencies.cloudTrailClient ??
    new CloudTrailClient(clientOptions(plan, plan.partnerProfile));
  const response = await client.send(
    new DescribeTrailsCommand({ includeShadowTrails: true }),
  );
  if (!Array.isArray(response.trailList))
    throw new Error(
      "CloudTrail did not return a trail inventory. Setup cannot verify audit capacity; nothing was deployed.",
    );
  // A multi-Region trail counts in this Region even when its home is elsewhere.
  const trails = new Set(response.trailList.map(({ TrailARN }) => TrailARN));
  if (trails.has(undefined))
    throw new Error(
      "CloudTrail returned an incomplete trail inventory. Nothing was deployed.",
    );
  if (trails.size >= 5)
    throw new Error(
      `CloudTrail already has ${trails.size} trails in ${plan.region}, including multi-Region trails. A new environment requires one free trail slot. Ask your administrator to review existing trails; setup will not delete trails or disable auditing. Nothing was deployed.`,
    );
}

function assertOwned(stack, state, account) {
  const tags = Object.fromEntries(
    (stack.Tags ?? []).map(({ Key, Value }) => [Key, Value]),
  );
  if (
    stack.StackId?.split(":")[4] !== account ||
    tags["shape:installation"] !== state.installationId ||
    tags["shape:environment"] !== state.plan.environment
  )
    throw new Error(
      "A stack with this name already exists and is not owned by this setup. Nothing was changed.",
    );
}

async function waitForStack(client, name, state, account, dependencies) {
  const sleep = dependencies.sleep ?? pause;
  for (
    let attempt = 0;
    attempt < (dependencies.pollAttempts ?? 240);
    attempt++
  ) {
    const stack = await existingStack(client, name);
    if (!stack) throw new Error("The deployment stack disappeared.");
    assertOwned(stack, state, account);
    if (["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(stack.StackStatus))
      return Object.fromEntries(
        (stack.Outputs ?? []).map(({ OutputKey, OutputValue }) => [
          OutputKey,
          OutputValue,
        ]),
      );
    if (!stack.StackStatus?.endsWith("_IN_PROGRESS"))
      throw new Error(
        `Stack ${name} stopped at ${stack.StackStatus}. Inspect its CloudFormation events; no resources were deleted by setup.`,
      );
    if (attempt % 6 === 0)
      dependencies.progress?.(`Waiting for ${name}: ${stack.StackStatus}`);
    await sleep(5000);
  }
  throw new Error(
    `Deployment of ${name} is still pending. Rerun setup to resume; resources were not deleted.`,
  );
}

/** CloudFormation remains the only resource lifecycle owner. */
export async function deploySetupStack(
  { state, side, template, parameters, baseOnly = false },
  dependencies = {},
) {
  const plan = state.plan;
  const name = side === "partner" ? plan.partnerStack : plan.customerStack;
  const account =
    side === "partner" ? plan.partnerAccount : plan.customerAccount;
  const profile =
    side === "partner" ? plan.partnerProfile : plan.customerProfile;
  const client =
    dependencies.client ??
    new CloudFormationClient(clientOptions(plan, profile));
  let existing = await existingStack(client, name);
  if (existing) {
    assertOwned(existing, state, account);
    if (
      existing.StackStatus?.endsWith("_IN_PROGRESS") &&
      existing.StackStatus !== "REVIEW_IN_PROGRESS"
    ) {
      await waitForStack(client, name, state, account, dependencies);
      existing = await existingStack(client, name);
    }
    // Never remove a completed cross-account share while resuming the base stage.
    if (
      baseOnly &&
      ["CREATE_COMPLETE", "UPDATE_COMPLETE"].includes(existing.StackStatus)
    )
      return Object.fromEntries(
        (existing.Outputs ?? []).map(({ OutputKey, OutputValue }) => [
          OutputKey,
          OutputValue,
        ]),
      );
    if (
      !["CREATE_COMPLETE", "UPDATE_COMPLETE", "REVIEW_IN_PROGRESS"].includes(
        existing.StackStatus,
      )
    )
      throw new Error(
        `Stack ${name} requires administrator recovery from ${existing.StackStatus}. Setup will not delete it.`,
      );
  }
  if (
    side === "partner" &&
    (!existing || existing.StackStatus === "REVIEW_IN_PROGRESS")
  )
    await checkAuditCapacity(plan, dependencies);
  const supplied = new Map(Object.entries(parameters));
  const previous = (existing?.Parameters ?? [])
    .filter(({ ParameterKey }) => !supplied.has(ParameterKey))
    .map(({ ParameterKey }) => ({ ParameterKey, UsePreviousValue: true }));
  const changeSet = `shape-${randomUUID()}`;
  const created = await client.send(
    new CreateChangeSetCommand({
      StackName: name,
      ChangeSetName: changeSet,
      ChangeSetType:
        existing && existing.StackStatus !== "REVIEW_IN_PROGRESS"
          ? "UPDATE"
          : "CREATE",
      TemplateBody: JSON.stringify(template),
      Parameters: [
        ...previous,
        ...Object.entries(parameters).map(([ParameterKey, ParameterValue]) => ({
          ParameterKey,
          ParameterValue,
        })),
      ],
      Capabilities: ["CAPABILITY_NAMED_IAM"],
      Tags: [
        { Key: "Project", Value: "SHAPE" },
        { Key: "shape:environment", Value: plan.environment },
        { Key: "shape:installation", Value: state.installationId },
      ],
    }),
  );
  const id = created.Id;
  if (!id) throw new Error("CloudFormation did not return a change set ID.");
  for (
    let attempt = 0;
    attempt < (dependencies.pollAttempts ?? 240);
    attempt++
  ) {
    const changes = await client.send(
      new DescribeChangeSetCommand({ StackName: name, ChangeSetName: id }),
    );
    if (changes.Status === "FAILED") {
      if (
        /didn.t contain changes|No updates are to be performed/.test(
          changes.StatusReason ?? "",
        )
      )
        return waitForStack(client, name, state, account, dependencies);
      throw new Error(
        `CloudFormation could not prepare ${name}. Review change set ${changeSet}; no execution was requested.`,
      );
    }
    if (changes.Status === "CREATE_COMPLETE") {
      const rows = [...(changes.Changes ?? [])];
      let token = changes.NextToken;
      while (token) {
        const page = await client.send(
          new DescribeChangeSetCommand({
            StackName: name,
            ChangeSetName: id,
            NextToken: token,
          }),
        );
        rows.push(...(page.Changes ?? []));
        token = page.NextToken;
      }
      const preview = {
        account,
        region: plan.region,
        stack: name,
        changeSet: id,
        changes: rows.map(({ ResourceChange: resource }) => ({
          action: resource?.Action,
          type: resource?.ResourceType,
          resource: resource?.LogicalResourceId,
          replacement: resource?.Replacement,
        })),
      };
      if (
        preview.changes.some(
          ({ action, replacement }) =>
            action === "Remove" ||
            replacement === "True" ||
            replacement === "Conditional",
        )
      )
        throw new Error(
          `Setup will not execute removals or replacements in ${name}. Review the change set through the advanced path.`,
        );
      if (
        !(await dependencies.requestApproval?.({
          label: "EXECUTE_AWS_CHANGE_SET",
          preview,
          digest: setupDigest(preview),
        }))
      )
        throw new Error(
          `Deployment declined. Change set ${changeSet} remains unexecuted; rerun setup to resume.`,
        );
      await client.send(
        new ExecuteChangeSetCommand({ StackName: name, ChangeSetName: id }),
      );
      return waitForStack(client, name, state, account, dependencies);
    }
    await (dependencies.sleep ?? pause)(3000);
  }
  throw new Error(
    `Change set ${changeSet} is still preparing. Rerun setup to resume.`,
  );
}

export async function acceptSetupShare(plan, shareArn, dependencies = {}) {
  if (
    !shareArn?.startsWith(
      `arn:aws:ram:${plan.region}:${plan.partnerAccount}:resource-share/`,
    )
  )
    throw new Error("The stack returned an invalid partner share ARN.");
  const client =
    dependencies.client ??
    new RAMClient(clientOptions(plan, plan.customerProfile));
  for (
    let attempt = 0;
    attempt < (dependencies.pollAttempts ?? 12);
    attempt++
  ) {
    const result = await client.send(
      new GetResourceShareInvitationsCommand({ resourceShareArns: [shareArn] }),
    );
    const invitations = (result.resourceShareInvitations ?? []).filter(
      (entry) =>
        entry.resourceShareArn === shareArn &&
        entry.senderAccountId === plan.partnerAccount &&
        entry.receiverAccountId === plan.customerAccount,
    );
    if (invitations.length > 1)
      throw new Error(
        "The exact share has multiple invitations; review RAM before resuming.",
      );
    const invitation = invitations[0];
    if (invitation?.status === "ACCEPTED") return;
    if (invitation?.status === "PENDING") {
      const preview = {
        partnerAccount: plan.partnerAccount,
        customerAccount: plan.customerAccount,
        shareArn,
      };
      if (
        !(await dependencies.requestApproval?.({
          label: "ACCEPT_PARTNER_SHARE",
          preview,
          digest: setupDigest(preview),
        }))
      )
        throw new Error(
          "Customer share acceptance declined. No unrelated invitation was accepted.",
        );
      await client.send(
        new AcceptResourceShareInvitationCommand({
          resourceShareInvitationArn: invitation.resourceShareInvitationArn,
        }),
      );
      return;
    }
    if (invitation)
      throw new Error(
        "The partner share invitation is not pending/accepted. Review RAM and resume.",
      );
    // Organization shares may not need an invitation; the subsequent MCP read is authoritative.
    if (attempt === (dependencies.pollAttempts ?? 12) - 1) return;
    await (dependencies.sleep ?? pause)(5000);
  }
}

export async function waitForRegistry(plan, registryId, dependencies = {}) {
  const client =
    dependencies.client ??
    new AgentRegistryControlClient(clientOptions(plan, plan.partnerProfile));
  for (
    let attempt = 0;
    attempt < (dependencies.pollAttempts ?? 120);
    attempt++
  ) {
    const registry = await client.send(new GetRegistryCommand({ registryId }));
    if (registry.status === "READY") return;
    if (!["CREATING", "UPDATING"].includes(registry.status))
      throw new Error(
        "Registry is not ready. Inspect its AWS status before resuming.",
      );
    await (dependencies.sleep ?? pause)(5000);
  }
  throw new Error("Registry is still preparing. Rerun setup to resume.");
}

export async function provisionEnvironment(
  session,
  templates,
  dependencies = {},
) {
  const { state } = session;
  const { plan } = state;
  const deploy = dependencies.deploy ?? deploySetupStack;
  state.outputs.partner = await deploy(
    {
      state,
      side: "partner",
      template: templates.partner,
      parameters: { RegistryName: plan.registryName },
      baseOnly: true,
    },
    dependencies,
  );
  await session.save();
  if (plan.deployment === "cross-account") {
    state.outputs.customer = await deploy(
      {
        state,
        side: "customer",
        template: templates.customer,
        parameters: {
          PartnerAccountId: plan.partnerAccount,
          PartnerRegistryId: state.outputs.partner.RegistryId,
          WorkspaceRoleName: plan.workspaceRoleName,
          PartnerArtifactReaderRoleName: plan.crossAccountArtifactRoleName,
          ArtifactReaderExternalId: state.externalId,
        },
      },
      dependencies,
    );
    await session.save();
    state.outputs.partner = await deploy(
      {
        state,
        side: "partner",
        template: templates.partner,
        parameters: {
          RegistryName: plan.registryName,
          ConsumerSharePrincipal: plan.customerAccount,
          ArtifactReaderPrincipalArn:
            state.outputs.customer.FdeWorkspaceRoleArn,
          ArtifactReaderExternalId: state.externalId,
          ArtifactReaderRoleName: plan.crossAccountArtifactRoleName,
          CustomerArtifactPrefix: "artifacts/p2p/",
        },
      },
      dependencies,
    );
    await session.save();
    await (dependencies.acceptShare ?? acceptSetupShare)(
      plan,
      state.outputs.partner.ConsumerShareArn,
      dependencies,
    );
  }
  await (dependencies.waitRegistry ?? waitForRegistry)(
    plan,
    state.outputs.partner.RegistryId,
    dependencies,
  );
  return state;
}
