import { createInterface } from "node:readline/promises";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from "@aws-sdk/client-cloudformation";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import {
  connectionVersion,
  mcpConfiguration,
  readJsonFile,
  resolveConnection,
  saveConnection,
  validateConnection,
} from "./config.mjs";
import {
  assertIdentity,
  doctor,
  installedRuntime,
  probeRegistry,
  profileIdentity,
} from "./diagnostics.mjs";
import { installSamples, reviewSamples } from "./samples.mjs";

async function question(message, fallback) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    if (fallback !== undefined) return fallback;
    throw new Error(
      `Supply ${message} using an explicit option or approved connection file.`,
    );
  }
  const reader = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return (
      (
        await reader.question(`${message}${fallback ? ` [${fallback}]` : ""}: `)
      ).trim() || fallback
    );
  } finally {
    reader.close();
  }
}

export function confirmationText(label, preview) {
  if (label === "PREPARE_SHAPE_ENVIRONMENT")
    return [
      `Create/resume SHAPE environment: ${preview.environment}`,
      `Deployment: ${preview.deployment}; Region: ${preview.region}`,
      `Partner: ${preview.partnerAccount} (${preview.partnerProfile})`,
      `Customer: ${preview.customerAccount} (${preview.customerProfile})`,
      ...preview.awsResources.map((entry) => `  - ${entry}`),
      `Charge categories: ${preview.chargeCategories.join(", ")}`,
      preview.dataRetention,
      "Each CloudFormation change set is reviewed before execution. Role profiles are reviewed separately.",
    ].join("\n");
  if (label === "EXECUTE_AWS_CHANGE_SET")
    return [
      `CloudFormation: ${preview.stack} (${preview.account}, ${preview.region})`,
      ...preview.changes.map(
        (entry) =>
          `  ${entry.action.padEnd(8)} ${entry.type} / ${entry.resource}`,
      ),
      `Exact change set: ${preview.changeSet}`,
    ].join("\n");
  if (label === "ADD_ROLE_PROFILES")
    return [
      `Add role profiles to ${preview.path}`,
      ...preview.profiles.map(
        (entry) =>
          `  ${entry.name} -> ${entry.roleArn} (source: ${entry.sourceProfile})`,
      ),
      "Existing sections are preserved and backed up. No access keys or session tokens are written.",
    ].join("\n");
  if (label === "ACCEPT_PARTNER_SHARE")
    return `Customer ${preview.customerAccount}: accept only partner ${preview.partnerAccount}'s share\n${preview.shareArn}`;
  return JSON.stringify(preview, null, 2);
}

export async function confirm({ label, preview, digest }) {
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new Error(
      "This write requires an interactive terminal and exact operator confirmation. There is no --yes publication option.",
    );
  process.stderr.write(
    `${confirmationText(label, preview)}\nExact preview digest: ${digest}\n`,
  );
  return (await question("Type APPROVE to continue")) === "APPROVE";
}

async function stackSettings(options) {
  if (options.mode !== "partner" || !options.profile || !options.region)
    throw new Error(
      "--stack requires partner mode, an explicit --profile and --region.",
    );
  const result = await new CloudFormationClient({
    region: options.region,
    credentials: fromIni({ profile: options.profile }),
  }).send(new DescribeStacksCommand({ StackName: options.stack }));
  const stack = result.Stacks?.[0];
  const outputs = Object.fromEntries(
    (stack?.Outputs ?? []).map((entry) => [entry.OutputKey, entry.OutputValue]),
  );
  const account = stack?.StackId?.split(":")[4];
  return {
    schemaVersion: connectionVersion,
    mode: "partner",
    region: options.region,
    registryId: outputs.RegistryId,
    registryOwnerAccount: account,
    expectedAccount: account,
    artifactBucket: outputs.ArtifactBucketName,
    artifactPrefix: options.artifactPrefix ?? "artifacts/",
    ...(options.capabilities?.split(",").includes("submit")
      ? {
          publisherProfile: options.publisherProfile ?? options.profile,
          publisherRoleArn: outputs.PublisherRoleArn,
        }
      : {}),
    ...(options.capabilities?.split(",").includes("curate")
      ? {
          curatorProfile: options.curatorProfile ?? options.profile,
          curatorRoleArn: outputs.CuratorRoleArn,
        }
      : {}),
  };
}

export async function configure(options, dependencies = {}) {
  const runtime = await (dependencies.runtime ?? installedRuntime)();
  if (options.show) {
    const { config, path } = await resolveConnection({
      connection: options.connection,
    });
    return {
      config,
      path,
      block: mcpConfiguration(config, path, runtime, options.format ?? "mcp"),
    };
  }
  if (options.connectionFile && options.stack)
    throw new Error(
      "Choose an approved connection file OR a reference stack, not both.",
    );
  const ask = dependencies.question ?? question;
  let raw;
  if (options.stack) raw = await stackSettings(options);
  else {
    const file =
      options.connectionFile ?? (await ask("Approved connection file"));
    raw = await readJsonFile(file);
  }
  if (raw.mode && options.mode && raw.mode !== options.mode)
    throw new Error(
      "The approved settings belong to a different mode. Obtain the intended connection settings.",
    );
  const mode =
    options.mode ?? raw.mode ?? (await ask("Mode (partner/customer)"));
  const workspace = await realpath(resolve(options.workspace ?? process.cwd()));
  const config = validateConnection({
    ...raw,
    schemaVersion: raw.schemaVersion ?? connectionVersion,
    mode,
    repositoryRoot: workspace,
    catalogProfile:
      options.profile ??
      (await ask("Your authorized catalog AWS profile", raw.catalogProfile)),
    capabilities: options.capabilities?.split(",") ??
      raw.capabilities ?? ["browse"],
    ...(options.publisherProfile
      ? { publisherProfile: options.publisherProfile }
      : {}),
    ...(options.curatorProfile
      ? { curatorProfile: options.curatorProfile }
      : {}),
    ...(options.portfolio
      ? { portfolioPath: resolve(workspace, options.portfolio) }
      : {}),
    ...(options.starterPortfolio
      ? { starterPortfolio: options.starterPortfolio }
      : {}),
  });
  if (config.portfolioPath) {
    const { preparePortfolio } =
      await import("../../packages/core/dist/index.js");
    await preparePortfolio(config.portfolioPath);
  }
  let identity;
  let verificationStage = "catalog identity";
  try {
    identity = await (dependencies.identity ?? profileIdentity)(config);
    assertIdentity(identity, config);
    verificationStage = "official Registry MCP discovery";
    await (dependencies.registry ?? probeRegistry)(config, runtime, {
      read: true,
    });
    // Separate publisher/curator roles are identities, not grants or write tests.
    const principals = [];
    for (const authority of ["publisher", "curator"]) {
      if (config[`${authority}Profile`]) {
        verificationStage = `${authority} identity`;
        const observed = await (dependencies.identity ?? profileIdentity)(
          config,
          config[`${authority}Profile`],
          config[`${authority}RoleArn`],
        );
        if (observed.Account !== config.registryOwnerAccount)
          throw new Error(
            "Publication identity does not belong to the approved owner account.",
          );
        principals.push(
          observed.Arn.replace(
            /^(arn:aws:sts::\d+:assumed-role\/[^/]+)\/.+$/,
            "$1",
          ),
        );
      }
    }
    if (principals.length === 2 && principals[0] === principals[1])
      throw new Error(
        "Publisher and curator profiles resolve to the same effective authority.",
      );
  } catch {
    throw new Error(
      `AWS verification failed at ${verificationStage}. Check the explicitly named profile, expected account, Registry MCP permissions and network. Renew sign-in if expired. No settings were saved and no fallback identity was used.`,
    );
  }
  const preview = {
    mode,
    authenticatedAccount: identity.Account,
    authenticatedIdentity: identity.Arn,
    workspace,
    registryId: config.registryId,
    region: config.region,
    capabilities: config.capabilities,
    artifactBucket: config.artifactBucket ?? "not configured",
    artifactPrefix: config.artifactPrefix ?? "not configured",
    portfolioBound: Boolean(config.portfolioPath || config.starterPortfolio),
    awsPermissionChanges: false,
    clientFilesEdited: false,
  };
  process.stderr.write(
    `Review private connection:\n${JSON.stringify(preview, null, 2)}\n`,
  );
  if (
    options.confirm !== true &&
    (await ask("Save this private connection? (yes/no)", "no")) !== "yes"
  )
    throw new Error("Connection was not saved.");
  const path = await (dependencies.save ?? saveConnection)(config, {
    replace: options.replace === true,
  });
  return {
    config,
    path,
    block: mcpConfiguration(config, path, runtime, options.format ?? "mcp"),
  };
}

export function configurationRoute(options) {
  const advanced = [
    "existing",
    "mode",
    "connectionFile",
    "stack",
    "portfolio",
    "capabilities",
    "publisherProfile",
    "curatorProfile",
    "starterPortfolio",
    "artifactPrefix",
    "connection",
    "replace",
  ].some((key) => Boolean(options[key]));
  if ((advanced || options.show) && (options.deployment || options.plan))
    throw new Error(
      "Choose guided deployment OR advanced existing-resource configuration, not both.",
    );
  return options.show || advanced ? "existing" : "guided";
}

export async function runSetupCommand(operation, options = {}) {
  if (
    ["samples", "sample-review"].includes(operation) &&
    !["p2p", "invoice-exceptions"].includes(options.sample)
  )
    throw new Error(
      "Supported sample: invoice-exceptions (procure-to-pay). The original p2p identifier is also accepted.",
    );
  if (operation === "configure") {
    if (configurationRoute(options) === "guided") {
      const { guidedConfigure } = await import("./wizard.mjs");
      const result = await guidedConfigure(options, {
        ask: question,
        requestApproval: confirm,
        configureExisting: configure,
      });
      if (result.plan && result.awsWrites === false) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.existing) {
        process.stdout.write(
          `${JSON.stringify(result.existing.block, null, 2)}\n`,
        );
      } else {
        process.stderr.write(
          `SHAPE environment configured (${result.deployment}).\nPartner project: ${result.workspaces.partner}\nPartner MCP JSON: ${result.partner.mcpPath}\nCustomer project: ${result.workspaces.customer}\nCustomer MCP JSON: ${result.customer.mcpPath}\nCopy each block into its intended coding-agent client and reload it.\n${result.deployment === "single-account" ? "This is a real same-account evaluation, not a cross-account isolation test.\n" : ""}Approval forms and activation must still be tested in your coding agent. Sample submission/approval results reflect Registry state, not workload execution.\n`,
        );
        process.stdout.write(
          `${JSON.stringify(
            {
              partner: result.partner.block,
              customer: result.customer.block,
              samples: result.sampleResult,
            },
            null,
            2,
          )}\n`,
        );
      }
      return;
    }
    const { path, block } = await configure(options);
    process.stderr.write(
      `Private settings: ${path}\nCopy both MCP entries into the intended client configuration and reload it. Client approvals and activation are NOT YET VERIFIED.\n`,
    );
    process.stdout.write(`${JSON.stringify(block, null, 2)}\n`);
    return;
  }
  const { config } = await resolveConnection({
    connection: options.connection,
  });
  const runtime = await installedRuntime();
  if (operation === "doctor") {
    const result = await doctor(config, runtime);
    if (options.json)
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      process.stdout.write(`SHAPE ${result.mode} connection\n`);
      for (const check of result.checks)
        process.stdout.write(
          `${check.status.padEnd(8)} ${check.name}${check.message ? `: ${check.message}` : ""}\n`,
        );
      process.stdout.write(
        "AWS resource changes: none. Connection checks are not end-to-end execution proof.\n",
      );
    }
    if (!result.readyForClientVerification) process.exitCode = 1;
    return;
  }
  if (operation === "samples" || operation === "sample-review") {
    if (!options.dryRun) {
      const result = await doctor(config, runtime);
      if (!result.readyForClientVerification)
        throw new Error(
          "Connection checks failed. Run shape doctor and resolve failures before sample submission.",
        );
    }
    try {
      const result =
        operation === "sample-review"
          ? await reviewSamples(config, {
              requestApproval: confirm,
              progress: (message) => process.stderr.write(`${message}\n`),
              ...(options.reason ? { reason: options.reason } : {}),
              reviewReason: () =>
                question(
                  "After inspecting the listed source, enter your curator review reason (blank cancels)",
                ),
            })
          : await installSamples(config, options, { requestApproval: confirm });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } catch (error) {
      if (error.completed)
        process.stderr.write(
          `${JSON.stringify({ completed: error.completed, failedAsset: error.failedAsset }, null, 2)}\n`,
        );
      throw error;
    }
  }
}
