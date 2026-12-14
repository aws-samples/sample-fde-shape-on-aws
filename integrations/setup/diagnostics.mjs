import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import {
  STSClient,
  GetCallerIdentityCommand,
  AssumeRoleCommand,
} from "@aws-sdk/client-sts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  installationRoot,
  mcpConfiguration,
  readJsonFile,
  sanitizedEnvironment,
} from "./config.mjs";

const exec = promisify(execFile);
export async function executable(name, env = process.env) {
  const candidates = name.includes("/")
    ? [resolve(name)]
    : (env.PATH ?? "")
        .split(delimiter)
        .filter(Boolean)
        .map((path) => join(path, name));
  for (const path of candidates) {
    try {
      await access(path, constants.X_OK);
      return await realpath(path);
    } catch {
      /* Try the next explicit PATH entry. */
    }
  }
  throw new Error(
    `Executable ${name} is unavailable. Run the SHAPE installer first.`,
  );
}

export async function installedRuntime(root = installationRoot) {
  const metadata = await readJsonFile(
    join(root, ".shape-installation.json"),
  ).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  const runtime = metadata?.runtime ?? {
    node: process.execPath,
    uvx: await executable("uvx"),
  };
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (![22, 24].includes(major) || (major === 22 && minor < 12))
    throw new Error(
      "Run SHAPE with supported Node 22 or 24, not the ambient runtime.",
    );
  for (const key of ["node", "uvx"]) await access(runtime[key], constants.X_OK);
  return { ...runtime, root };
}

export async function profileIdentity(
  config,
  profile = config.catalogProfile,
  roleArn,
) {
  // Guided setup may have appended this role after the deployment identity was
  // resolved in this same process. Do not reuse the SDK's pre-append INI cache.
  const source = fromIni({ profile, ignoreCache: true });
  let credentials = source;
  if (roleArn) {
    const sts = new STSClient({
      region: config.region,
      credentials: source,
      requestHandler: { connectionTimeout: 10000, requestTimeout: 20000 },
    });
    const result = await sts.send(
      new AssumeRoleCommand({
        RoleArn: roleArn,
        RoleSessionName: "shape-setup-check",
        DurationSeconds: 900,
      }),
    );
    if (
      !result.Credentials?.AccessKeyId ||
      !result.Credentials.SecretAccessKey ||
      !result.Credentials.SessionToken
    )
      throw new Error("The approved role returned incomplete credentials.");
    credentials = {
      accessKeyId: result.Credentials.AccessKeyId,
      secretAccessKey: result.Credentials.SecretAccessKey,
      sessionToken: result.Credentials.SessionToken,
    };
  }
  const client = new STSClient({
    region: config.region,
    credentials,
    requestHandler: { connectionTimeout: 10000, requestTimeout: 20000 },
  });
  const identity = await client.send(new GetCallerIdentityCommand({}));
  if (!identity.Account || !identity.Arn)
    throw new Error("AWS returned an incomplete calling identity.");
  return identity;
}

export function assertIdentity(identity, config) {
  if (identity.Account !== config.expectedAccount)
    throw new Error(
      "The named catalog profile resolves to a different account than approved.",
    );
  if (config.expectedCatalogRoleArn) {
    const [, account, role] =
      /^arn:aws:iam::(\d{12}):role\/(.+)$/.exec(
        config.expectedCatalogRoleArn,
      ) ?? [];
    const roleName = role?.split("/").at(-1);
    if (
      !identity.Arn.startsWith(
        `arn:aws:sts::${account}:assumed-role/${roleName}/`,
      ) &&
      identity.Arn !== config.expectedCatalogRoleArn
    )
      throw new Error(
        "The named profile does not resolve to the approved catalog-reader role.",
      );
  }
}

export async function probeRegistry(
  config,
  runtime,
  { read = false, timeoutMs = 30000 } = {},
) {
  const definition = mcpConfiguration(
    config,
    "/unused/private-settings.json",
    runtime,
  ).mcpServers["agent-registry"];
  const transport = new StdioClientTransport({
    ...definition,
    env: { ...sanitizedEnvironment(), ...definition.env },
    stderr: "pipe",
  });
  const client = new Client(
    { name: "shape-setup", version: "1.0.0" },
    { capabilities: {} },
  );
  let timer;
  try {
    await Promise.race([
      (async () => {
        await client.connect(transport);
        const listed = await client.listTools();
        if (
          !listed.tools.some(
            (tool) => tool.name === "search_discoverable_registry_records",
          ) ||
          !listed.tools.some(
            (tool) => tool.name === "list_discoverable_registry_records",
          )
        )
          throw new Error("Official Registry discovery tools are missing.");
        if (read) {
          const result = await client.callTool({
            name: "list_discoverable_registry_records",
            arguments: { maxResults: 1 },
          });
          if (result.isError)
            throw new Error("Registry rejected the read-only discovery check.");
        }
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Official Registry MCP startup timed out.")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}

export async function doctor(config, runtime, dependencies = {}) {
  const checks = [];
  const check = async (name, operation) => {
    try {
      await operation();
      checks.push({ name, status: "PASS" });
      return true;
    } catch (error) {
      // Do not print SDK errors: credential_process stderr and server output may contain secrets.
      checks.push({
        name,
        status: "FAIL",
        message:
          error.safeSetupMessage ??
          "Check the named profile, approved settings, network and permissions. No fallback identity was used.",
      });
      return false;
    }
  };
  const identity = dependencies.identity ?? profileIdentity;
  await check("Local CLI, MCP server and official proxy", async () => {
    await access(join(runtime.root, "packages/mcp-server/dist/index.js"));
    await exec(
      runtime.uvx,
      [
        "--offline",
        "--from",
        "mcp-proxy-for-aws-cli==1.8.0",
        "mcp-proxy-for-aws",
        "--help",
      ],
      {
        timeout: 20000,
        env: {
          ...sanitizedEnvironment(),
          ...(runtime.uvCache ? { UV_CACHE_DIR: runtime.uvCache } : {}),
          ...(runtime.pythonDirectory
            ? { UV_PYTHON_INSTALL_DIR: runtime.pythonDirectory }
            : {}),
        },
      },
    );
  });
  const catalogReady = await check(
    "Catalog profile identity and expected account",
    async () => {
      assertIdentity(await identity(config), config);
    },
  );
  if (catalogReady)
    await check("Official Registry MCP handshake and read-only discovery", () =>
      (dependencies.registry ?? probeRegistry)(config, runtime, { read: true }),
    );
  else
    checks.push({
      name: "Official Registry MCP",
      status: "NOT RUN",
      message: "Catalog identity failed.",
    });
  if (config.artifactProfile || config.artifactReaderRoleArn) {
    await check("Separate artifact-reader identity", async () => {
      if (dependencies.artifact) return dependencies.artifact(config);
      if (config.artifactProfile) {
        await identity(config, config.artifactProfile);
        return;
      }
      const sts = new STSClient({
        region: config.region,
        credentials: fromIni({ profile: config.catalogProfile }),
      });
      const result = await sts.send(
        new AssumeRoleCommand({
          RoleArn: config.artifactReaderRoleArn,
          ExternalId: config.artifactReaderExternalId,
          RoleSessionName: "shape-artifact-check",
          DurationSeconds: 900,
        }),
      );
      if (!result.Credentials?.AccessKeyId)
        throw new Error("Artifact role assumption failed.");
    });
  } else
    checks.push({
      name: "Separate artifact-reader identity",
      status: "NOT RUN",
      message: "No artifact-reader authority configured.",
    });
  for (const capability of ["publisher", "curator"]) {
    if (config[`${capability}Profile`])
      await check(
        `${capability} identity (not a permission/write test)`,
        async () => {
          const observed = await identity(
            config,
            config[`${capability}Profile`],
            config[`${capability}RoleArn`],
          );
          if (observed.Account !== config.registryOwnerAccount)
            throw new Error(
              "Publication identity is outside the configured owner account.",
            );
        },
      );
  }
  for (const name of [
    "Exact artifact download: no asset selected",
    "Coding-agent startup and genuine human approval",
    "Publication and curator content inspection",
    "Native execution",
  ])
    checks.push({ name, status: "NOT RUN" });
  return {
    schemaVersion: "shape.setup-diagnostics.v1",
    mode: config.mode,
    workspace: config.repositoryRoot,
    checks,
    readyForClientVerification: !checks.some(
      (entry) => entry.status === "FAIL",
    ),
    awsResourceChanges: false,
  };
}
