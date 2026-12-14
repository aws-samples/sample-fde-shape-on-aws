import { mkdir, realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { connectionVersion, contained, readJsonFile } from "./config.mjs";
import { profileIdentity } from "./diagnostics.mjs";
import { saveRoleProfiles } from "./profiles.mjs";
import {
  deploymentPlan,
  environmentSession,
  provisionEnvironment,
  setupDigest,
  synthesizeSetupTemplates,
} from "./provision.mjs";
import { installSamples, reviewSamples } from "./samples.mjs";
import { resolveInsideWithoutSymlinks } from "../../packages/core/dist/index.js";
import { open, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";

async function privateJson(path, value) {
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

export function environmentConnections(state, roots, samples = false) {
  const { plan, outputs } = state;
  const partner = outputs.partner;
  const prefix = plan.rolePrefix;
  const roleProfiles = [
    ["reader", partner.ConsumerRoleArn],
    ["artifacts", partner.PortfolioArtifactReaderRoleArn],
    ["publisher", partner.PublisherRoleArn],
    ["curator", partner.CuratorRoleArn],
  ].map(([suffix, roleArn]) => ({
    name: `${prefix}-${suffix}`,
    roleArn,
    sourceProfile: plan.partnerProfile,
    region: plan.region,
  }));
  if (plan.deployment === "cross-account")
    roleProfiles.push({
      name: `${prefix}-customer`,
      roleArn: outputs.customer.FdeWorkspaceRoleArn,
      sourceProfile: plan.customerProfile,
      region: plan.region,
    });
  const base = {
    schemaVersion: connectionVersion,
    region: plan.region,
    registryId: partner.RegistryId,
    registryOwnerAccount: plan.partnerAccount,
    artifactBucket: partner.ArtifactBucketName,
    artifactPrefix: "artifacts/p2p/",
  };
  const customerProfile =
    plan.deployment === "cross-account"
      ? `${prefix}-customer`
      : `${prefix}-reader`;
  return {
    roleProfiles,
    partner: {
      ...base,
      mode: "partner",
      repositoryRoot: roots.partner,
      expectedAccount: plan.partnerAccount,
      expectedCatalogRoleArn: partner.ConsumerRoleArn,
      catalogProfile: `${prefix}-reader`,
      artifactPrefix: "artifacts/p2p/",
      artifactProfile: `${prefix}-artifacts`,
      capabilities: ["browse", "submit", "curate"],
      publisherProfile: `${prefix}-publisher`,
      curatorProfile: `${prefix}-curator`,
      ...(samples ? { starterPortfolio: "p2p" } : {}),
    },
    customer: {
      ...base,
      mode: "customer",
      repositoryRoot: roots.customer,
      expectedAccount: plan.customerAccount,
      expectedCatalogRoleArn:
        plan.deployment === "cross-account"
          ? outputs.customer.FdeWorkspaceRoleArn
          : partner.ConsumerRoleArn,
      catalogProfile: customerProfile,
      capabilities: ["browse"],
      ...(plan.deployment === "cross-account"
        ? {
            artifactReaderRoleArn: partner.CustomerArtifactReaderRoleArn,
            artifactReaderExternalId: state.externalId,
          }
        : { artifactProfile: `${prefix}-artifacts` }),
    },
  };
}

async function workspace(path) {
  const absolute = resolve(path);
  // Reject symlink traversal before mkdir, including for an existing customer project.
  let ancestor = absolute;
  while (true) {
    try {
      await realpath(ancestor);
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = resolve(ancestor, "..");
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
  await resolveInsideWithoutSymlinks(ancestor, absolute, {
    allowMissing: true,
  });
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  return realpath(absolute);
}

export async function guidedConfigure(options, dependencies) {
  const { ask, requestApproval, configureExisting } = dependencies;
  const progress =
    dependencies.progress ??
    ((message) => process.stderr.write(`${message}\n`));
  if (!options.deployment && !options.plan) {
    const action = await ask(
      "1: Create a SHAPE environment; 2: Connect to an existing catalog",
      "1",
    );
    if (action === "2")
      return {
        existing: await configureExisting({ ...options, existing: true }),
      };
    if (action !== "1") throw new Error("Choose 1 or 2.");
  }
  let deployment = options.deployment;
  if (!deployment) {
    const choice = await ask(
      "1: One-account evaluation; 2: Partner/customer cross-account setup",
      "1",
    );
    if (!["1", "2"].includes(choice)) throw new Error("Choose 1 or 2.");
    deployment = choice === "1" ? "single-account" : "cross-account";
  }
  const partnerProfile =
    options.partnerProfile ??
    options.profile ??
    (await ask(
      "Partner deployment AWS profile",
      process.env.AWS_PROFILE ?? "default",
    ));
  const customerProfile =
    deployment === "cross-account"
      ? (options.customerProfile ??
        (await ask("Customer deployment AWS profile")))
      : partnerProfile;
  const region =
    options.region ??
    (await ask("AWS Region", process.env.AWS_REGION ?? "us-west-2"));
  const environment =
    options.environment ?? (await ask("Environment name", "starter"));
  const partnerRoot = await realpath(
    resolve(options.workspace ?? process.cwd()),
  );
  const customerRoot = resolve(
    options.customerWorkspace ?? join(partnerRoot, "shape-customer"),
  );
  if (customerRoot === partnerRoot || contained(customerRoot, partnerRoot))
    throw new Error(
      "Use separate partner and customer project directories; the customer root must not contain the partner root.",
    );
  const identities = dependencies.identity ?? profileIdentity;
  let partnerIdentity, customerIdentity;
  try {
    partnerIdentity = await identities({
      region,
      catalogProfile: partnerProfile,
    });
    customerIdentity =
      deployment === "cross-account"
        ? await identities({ region, catalogProfile: customerProfile })
        : partnerIdentity;
  } catch {
    throw new Error(
      "Deployment sign-in failed. Refresh the explicitly selected AWS profiles; no default fallback or AWS writes occurred.",
    );
  }
  const plan = deploymentPlan(
    { deployment, environment, region, partnerProfile, customerProfile },
    partnerIdentity,
    customerIdentity,
  );
  const session = await (dependencies.session ?? environmentSession)(
    plan,
    partnerRoot,
  );
  try {
    const stem = basename(session.path, ".json");
    const workspaces = { partner: partnerRoot, customer: customerRoot };
    if (
      session.state.workspaces &&
      setupDigest(session.state.workspaces) !== setupDigest(workspaces)
    )
      throw new Error(
        "This environment is bound to different project directories. Use its original directories or advanced connection setup.",
      );
    const templates = await (
      dependencies.synthesize ?? synthesizeSetupTemplates
    )(plan, join(session.directory, `${stem}-templates`));
    const preview = {
      ...plan,
      partnerWorkspace: partnerRoot,
      customerWorkspace: customerRoot,
      localRoleProfiles:
        "Explicitly reviewed additions to AWS config; existing sections preserved and backed up.",
      templates: Object.fromEntries(
        Object.entries(templates).map(([key, template]) => [
          key,
          setupDigest(template),
        ]),
      ),
      crossAccountIsolationTest: deployment === "cross-account",
    };
    const handoff = join(session.directory, `${stem}-deployment-plan.json`);
    await privateJson(handoff, { preview, templates });
    progress(`Deployment plan saved privately: ${handoff}`);
    if (options.plan) return { plan, handoff, awsWrites: false };
    if (
      !(await requestApproval({
        label: "PREPARE_SHAPE_ENVIRONMENT",
        preview,
        digest: setupDigest(preview),
      }))
    )
      throw new Error(
        "Environment setup declined. No AWS deployment or profile changes were made.",
      );
    session.state.workspaces = workspaces;
    await session.save();
    await (dependencies.provision ?? provisionEnvironment)(session, templates, {
      requestApproval,
      progress,
      ...dependencies.provisionDependencies,
    });
    const roots = {
      partner: partnerRoot,
      customer: await workspace(customerRoot),
    };
    const samples =
      options.samples === true ||
      (options.samples !== false &&
        (await ask(
          "Install the invoice-exception example assets? (yes/no)",
          "yes",
        )) === "yes");
    const connections = environmentConnections(session.state, roots, samples);
    const profileResult = await (dependencies.profiles ?? saveRoleProfiles)(
      connections.roleProfiles,
      {
        requestApproval,
      },
    );
    if (profileResult?.changed)
      progress(
        `Role profiles added. Existing AWS configuration backup: ${profileResult.backup ?? "not needed: new configuration file"}`,
      );
    const results = {};
    for (const mode of ["partner", "customer"]) {
      const approvedPath = join(
        session.directory,
        `${stem}-${mode}-settings.json`,
      );
      await privateJson(approvedPath, connections[mode]);
      // A prior binding is replaced only if it belongs to this exact environment's saved setup.
      const previousPath = session.state.connections?.[mode];
      let replace = false;
      if (previousPath) {
        const previous = await readJsonFile(previousPath, {
          privateFile: true,
        });
        if (
          previous.registryId !== connections[mode].registryId ||
          previous.repositoryRoot !== connections[mode].repositoryRoot
        )
          throw new Error(
            "An existing environment binding differs. Review it through advanced configuration.",
          );
        replace = true;
      }
      results[mode] = await configureExisting({
        mode,
        workspace: roots[mode],
        connectionFile: approvedPath,
        profile: connections[mode].catalogProfile,
        format: options.format ?? "mcp",
        confirm: true,
        replace,
      });
      session.state.connections ??= {};
      session.state.connections[mode] = results[mode].path;
      await session.save();
      const blockPath = join(session.directory, `${stem}-${mode}-mcp.json`);
      await privateJson(blockPath, results[mode].block);
      results[mode].mcpPath = blockPath;
    }
    let sampleResult = { status: "SKIPPED" };
    if (samples) {
      sampleResult = await (dependencies.installSamples ?? installSamples)(
        results.partner.config,
        {},
        { requestApproval },
      );
      if (
        (await ask(
          "Review the exact installed sample content as curator now? (yes/no)",
          "yes",
        )) === "yes"
      )
        sampleResult = await (dependencies.reviewSamples ?? reviewSamples)(
          results.partner.config,
          {
            requestApproval,
            progress,
            reviewReason: async () =>
              ask(
                "After inspecting the content, enter your curator review reason (blank cancels)",
              ),
          },
        );
    }
    return {
      deployment,
      environment,
      workspaces: roots,
      partner: results.partner,
      customer: results.customer,
      sampleResult,
      statePath: session.path,
      crossAccountIsolationTest: deployment === "cross-account",
    };
  } catch (error) {
    // AWS SDK messages and subprocess stderr can contain private data. Preserve only our own bounded messages.
    if (error.$metadata || error.name?.endsWith("Exception"))
      throw new Error(
        `AWS setup could not finish. Inspect the named stacks/change sets in CloudFormation and refresh sign-in or deployment permissions. Resources and private progress at ${session.path} are retained; rerun with the same environment name. No fallback identity or automatic deletion was used.`,
      );
    throw error;
  } finally {
    await session.close();
  }
}
