import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertNoCredentials,
  artifactResourceLimits,
  resolveInsideWithoutSymlinks,
} from "../../packages/core/dist/index.js";

export const installationRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
export const connectionVersion = "shape.connection.v1";
export const proxyDistribution = "mcp-proxy-for-aws-cli==1.8.0";
const fields = new Set([
  "schemaVersion",
  "mode",
  "repositoryRoot",
  "region",
  "registryId",
  "registryOwnerAccount",
  "expectedAccount",
  "expectedCatalogRoleArn",
  "catalogProfile",
  "capabilities",
  "artifactBucket",
  "artifactPrefix",
  "artifactProfile",
  "artifactReaderRoleArn",
  "artifactReaderExternalId",
  "publisherProfile",
  "publisherRoleArn",
  "curatorProfile",
  "curatorRoleArn",
  "portfolioPath",
  "starterPortfolio",
  "artifactLimits",
]);

export function configHome(env = process.env) {
  return resolve(
    env.SHAPE_CONFIG_HOME ??
      join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "shape"),
  );
}

export function contained(root, path) {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
  );
}

function text(value, label, pattern = /^[^\x00-\x1f\x7f]{1,1024}$/) {
  if (typeof value !== "string" || !pattern.test(value))
    throw new Error(`Invalid or missing ${label}.`);
  return value;
}

export function validateConnection(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Connection settings must be a JSON object.");
  if (value.artifactLimits !== undefined)
    artifactResourceLimits(value.artifactLimits);
  assertNoCredentials(value);
  for (const key of Object.keys(value)) {
    if (!fields.has(key))
      throw new Error(`Unsupported connection field: ${key}.`);
  }
  if (value.schemaVersion !== connectionVersion)
    throw new Error(`Connection schemaVersion must be ${connectionVersion}.`);
  if (!["partner", "customer"].includes(value.mode))
    throw new Error("Connection mode must be partner or customer.");
  text(value.repositoryRoot, "repositoryRoot");
  if (!isAbsolute(value.repositoryRoot))
    throw new Error("repositoryRoot must be an absolute directory.");
  text(value.region, "region", /^[a-z]{2}(?:-[a-z]+)+-\d$/);
  text(value.registryId, "registryId", /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
  for (const key of ["registryOwnerAccount", "expectedAccount"])
    text(value[key], key, /^\d{12}$/);
  const profileFields = [
    "catalogProfile",
    "artifactProfile",
    "publisherProfile",
    "curatorProfile",
  ];
  for (const key of profileFields) {
    if (key === "catalogProfile" || value[key] !== undefined)
      text(value[key], key, /^[A-Za-z0-9][A-Za-z0-9_.@+=, -]{0,127}$/);
  }
  for (const key of [
    "expectedCatalogRoleArn",
    "artifactReaderRoleArn",
    "publisherRoleArn",
    "curatorRoleArn",
  ]) {
    if (value[key] !== undefined)
      text(value[key], key, /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]+$/);
  }
  if (
    !Array.isArray(value.capabilities) ||
    value.capabilities.length === 0 ||
    new Set(value.capabilities).size !== value.capabilities.length ||
    value.capabilities.some(
      (entry) => !["browse", "submit", "curate"].includes(entry),
    )
  )
    throw new Error("Choose explicit browse, submit or curate capabilities.");
  if (!value.capabilities.includes("browse"))
    throw new Error("Every connection requires browse capability.");
  if (
    value.mode === "customer" &&
    (value.capabilities.some((entry) => entry !== "browse") ||
      [
        "publisherProfile",
        "publisherRoleArn",
        "curatorProfile",
        "curatorRoleArn",
        "portfolioPath",
        "starterPortfolio",
      ].some((key) => value[key] !== undefined))
  )
    throw new Error(
      "Customer connections cannot contain publication authority.",
    );
  for (const [capability, profile] of [
    ["submit", "publisherProfile"],
    ["curate", "curatorProfile"],
  ]) {
    if (value.capabilities.includes(capability) !== Boolean(value[profile]))
      throw new Error(
        `${capability} capability and ${profile} must be configured together.`,
      );
  }
  for (const [role, profile] of [
    ["publisherRoleArn", "publisherProfile"],
    ["curatorRoleArn", "curatorProfile"],
  ]) {
    if (value[role] && !value[profile])
      throw new Error(`${role} requires ${profile}.`);
  }
  if (
    value.publisherProfile &&
    value.curatorProfile &&
    (value.publisherRoleArn && value.curatorRoleArn
      ? value.publisherRoleArn === value.curatorRoleArn
      : !value.publisherRoleArn &&
        !value.curatorRoleArn &&
        value.publisherProfile === value.curatorProfile)
  )
    throw new Error("Publisher and curator authority must be separate.");
  if (value.artifactProfile && value.artifactReaderRoleArn)
    throw new Error(
      "Choose an artifact profile OR an artifact-reader role, not both.",
    );
  if (value.artifactReaderRoleArn)
    text(value.artifactReaderExternalId, "artifactReaderExternalId");
  else if (value.artifactReaderExternalId)
    throw new Error("An artifact external ID requires its reader role.");
  if (value.artifactBucket !== undefined) {
    text(
      value.artifactBucket,
      "artifactBucket",
      /^(?!.*\.\.)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
    );
    text(
      value.artifactPrefix,
      "artifactPrefix",
      /^artifacts\/(?:[A-Za-z0-9][A-Za-z0-9_-]*\/)*$/,
    );
  } else if (value.artifactPrefix !== undefined)
    throw new Error("artifactPrefix requires artifactBucket.");
  if (
    (value.artifactProfile ||
      value.artifactReaderRoleArn ||
      value.publisherProfile ||
      value.curatorProfile) &&
    !value.artifactBucket
  )
    throw new Error(
      "Artifact retrieval/publication requires a bucket and prefix.",
    );
  if (value.portfolioPath !== undefined) {
    text(value.portfolioPath, "portfolioPath");
    if (
      !isAbsolute(value.portfolioPath) ||
      !contained(value.repositoryRoot, value.portfolioPath)
    )
      throw new Error(
        "The bound contribution portfolio must be inside the partner workspace.",
      );
  }
  if (
    value.starterPortfolio !== undefined &&
    (value.starterPortfolio !== "p2p" || value.portfolioPath)
  )
    throw new Error(
      "Choose your workspace portfolio OR the fixed p2p starter portfolio.",
    );
  return structuredClone(value);
}

export async function readJsonFile(path, { privateFile = false } = {}) {
  const absolute = resolve(path);
  await resolveInsideWithoutSymlinks(dirname(absolute), absolute);
  const handle = await open(
    absolute,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 64 * 1024)
      throw new Error(
        "Settings must be a regular JSON file smaller than 64 KiB.",
      );
    if (
      privateFile &&
      ((stat.mode & 0o077) !== 0 ||
        (process.getuid && stat.uid !== process.getuid()))
    )
      throw new Error(
        "Private connection files must be owned by you with mode 0600.",
      );
    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

export async function loadConnection(path) {
  const config = validateConnection(
    await readJsonFile(path, { privateFile: true }),
  );
  const canonical = await realpath(config.repositoryRoot);
  if (canonical !== config.repositoryRoot)
    throw new Error(
      "The configured workspace has changed or is not canonical. Reconfigure.",
    );
  await resolveInsideWithoutSymlinks(canonical, ".");
  if (config.portfolioPath)
    await resolveInsideWithoutSymlinks(canonical, config.portfolioPath);
  return config;
}

export function connectionName(config) {
  return `${config.mode}-${createHash("sha256").update(config.repositoryRoot).digest("hex").slice(0, 12)}`;
}

export async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error(
      "SHAPE configuration directories must be private, owned directories (0700).",
    );
  return realpath(path);
}

export async function saveConnection(
  value,
  { home = configHome(), replace = false } = {},
) {
  const config = validateConnection(value);
  if (contained(config.repositoryRoot, resolve(home)))
    throw new Error(
      "Private connection settings must be outside the source workspace.",
    );
  const base = await privateDirectory(home);
  if (contained(config.repositoryRoot, base))
    throw new Error(
      "Private connection settings must be outside the source workspace.",
    );
  const directory = await privateDirectory(join(base, "connections"));
  const target = join(directory, `${connectionName(config)}.json`);
  await resolveInsideWithoutSymlinks(base, target, { allowMissing: true });
  const existing = await lstat(target).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing && !replace)
    throw new Error(
      "This workspace connection already exists. Confirm --replace to update it.",
    );
  if (existing && (!existing.isFile() || existing.isSymbolicLink()))
    throw new Error("Refusing to replace a non-regular connection file.");
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(config, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    // The directory is private. An exclusive link avoids clobbering another setup.
    if (!replace) {
      const { link } = await import("node:fs/promises");
      await link(temporary, target);
      await unlink(temporary);
    } else await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return target;
}

export async function resolveConnection({
  connection,
  workspace = process.cwd(),
  home = configHome(),
} = {}) {
  const root = await realpath(workspace);
  if (connection) {
    const path =
      isAbsolute(connection) || connection.includes(sep)
        ? resolve(connection)
        : join(
            home,
            "connections",
            `${connection.replace(/\.json$/, "")}.json`,
          );
    if (
      !isAbsolute(connection) &&
      !connection.includes(sep) &&
      !/^(partner|customer)-[a-f0-9]{12}(?:\.json)?$/.test(connection)
    )
      throw new Error(
        "Use a generated connection name or an absolute private JSON path.",
      );
    const config = await loadConnection(path);
    if (config.repositoryRoot !== root)
      throw new Error(
        "Run from the exact configured workspace, or configure this project first.",
      );
    return { config, path };
  }
  const directory = join(home, "connections");
  const entries = await readdir(directory).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const matches = [];
  const expectedNames = new Set(
    ["partner", "customer"].map(
      (mode) => `${connectionName({ mode, repositoryRoot: root })}.json`,
    ),
  );
  for (const name of entries.filter((entry) => expectedNames.has(entry))) {
    const path = join(directory, name);
    const config = await loadConnection(path);
    if (config.repositoryRoot === root) matches.push({ config, path });
  }
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? "Multiple connections match this workspace. Select --connection explicitly."
        : "No connection is bound to this workspace. Run shape configure here first.",
    );
  return matches[0];
}

export function sanitizedEnvironment(env = process.env) {
  const result = { ...env };
  for (const key of [
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_ROLE_ARN",
    "AWS_ROLE_SESSION_NAME",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_DEFAULT_PROFILE",
    "AWS_PROFILE",
    "AWS_ENDPOINT_URL",
    "AWS_ENDPOINT_URL_STS",
    "AWS_ENDPOINT_URL_S3",
  ])
    delete result[key];
  result.AWS_EC2_METADATA_DISABLED = "true";
  return result;
}

export function mcpConfiguration(config, path, runtime, format = "mcp") {
  validateConnection(config);
  if (!["mcp", "kiro", "claude"].includes(format))
    throw new Error("Supported MCP output formats: mcp, kiro, claude.");
  for (const field of ["node", "uvx"]) {
    if (!runtime[field] || !isAbsolute(runtime[field]))
      throw new Error(
        `The installed ${field} executable must be an absolute path.`,
      );
  }
  const proxyArgs = [
    "--offline",
    "--from",
    proxyDistribution,
    "mcp-proxy-for-aws",
    `https://agent-registry.${config.region}.api.aws/registry/${config.registryId}/mcp`,
    "--service",
    "agent-registry",
    "--region",
    config.region,
    "--profile",
    config.catalogProfile,
    "--disable-telemetry",
  ];
  return {
    mcpServers: {
      shape: {
        ...(format === "claude" ? { type: "stdio" } : {}),
        command: runtime.node,
        args: [
          join(runtime.root ?? installationRoot, "integrations/setup/mcp.mjs"),
        ],
        env: { SHAPE_WORKFLOW_CONFIG: resolve(path) },
      },
      "agent-registry": {
        ...(format === "claude" ? { type: "stdio" } : {}),
        command: runtime.uvx,
        args: proxyArgs,
        env: {
          AWS_PROFILE: config.catalogProfile,
          AWS_REGION: config.region,
          AWS_EC2_METADATA_DISABLED: "true",
          ...(runtime.uvCache ? { UV_CACHE_DIR: runtime.uvCache } : {}),
          ...(runtime.pythonDirectory
            ? { UV_PYTHON_INSTALL_DIR: runtime.pythonDirectory }
            : {}),
        },
      },
    },
  };
}
