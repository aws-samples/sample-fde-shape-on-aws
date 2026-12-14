#!/usr/bin/env node
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveInsideWithoutSymlinks } from "../packages/core/dist/index.js";
import { runAgentCore, verifyAgentCoreVersion } from "./lib/agentcore-cli.mjs";
import { nativeNames } from "./lib/native-project.mjs";

/**
 * Create an official, fresh scaffold without migrating an activated legacy
 * project. No AWS calls, deployment, dependency installation or file overwrite.
 */
export async function createP2PAgentCoreProject(options) {
  const names = nativeNames(options);
  const customerRepository = resolve(options.customerRepository);
  if (typeof options.projectDirectory !== "string" || !options.projectDirectory)
    throw new Error("A customer-relative project directory is required.");
  const projectRoot = await resolveInsideWithoutSymlinks(
    customerRepository,
    options.projectDirectory,
    { allowMissing: true },
  );
  if (projectRoot === customerRepository)
    throw new Error("Create a separate native project, not the customer root.");
  try {
    await lstat(projectRoot);
    throw new Error("The native project destination already exists.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await verifyAgentCoreVersion();
  const temporary = await mkdtemp(join(tmpdir(), "shape-native-scaffold-"));
  try {
    const result = runAgentCore(
      [
        "create",
        "--name",
        names.projectName,
        "--template",
        "empty",
        "--skip-install",
        "--skip-git",
        "--json",
      ],
      { cwd: temporary },
    );
    if (result.status !== 0)
      throw new Error(`Native scaffold failed: ${result.stderr}`);
    const scaffold = join(temporary, names.projectName);
    const config = JSON.parse(
      await readFile(join(scaffold, "agentcore/agentcore.json"), "utf8"),
    );
    if (config.version !== 2 || config.name !== names.projectName)
      throw new Error(
        "The pinned CLI did not create the requested v2 project.",
      );
    // Reserve an absent destination. Preserve any partial copy for inspection.
    await mkdir(dirname(projectRoot), { recursive: true });
    await resolveInsideWithoutSymlinks(
      customerRepository,
      options.projectDirectory,
      { allowMissing: true },
    );
    await mkdir(projectRoot);
    for (const entry of await readdir(scaffold))
      await cp(join(scaffold, entry), join(projectRoot, entry), {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    return { projectRoot, projectFormatVersion: 2, deploymentExecuted: false };
  } finally {
    // Only this invocation's generated temporary directory is removed.
    await rm(temporary, { recursive: true, force: true });
  }
}

function option(name) {
  const prefix = `--${name}=`;
  return process.argv
    .slice(2)
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  createP2PAgentCoreProject({
    customerRepository: option("customer-repository"),
    projectDirectory: option("project-directory"),
    projectName: option("project-name"),
    harnessName: option("harness-name"),
  })
    .then((result) => {
      console.log(JSON.stringify({ status: "SCAFFOLDED", ...result }));
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
