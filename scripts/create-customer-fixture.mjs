#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runGit(destination, args, environment = {}) {
  const result = spawnSync("git", args, {
    cwd: destination,
    encoding: "utf8",
    env: { ...process.env, ...environment },
  });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout.trim();
}

async function assertEmptyOrMissing(destination) {
  try {
    const info = await stat(destination);
    if (!info.isDirectory()) {
      throw new Error("Fixture destination exists and is not a directory.");
    }
    if ((await readdir(destination)).length > 0) {
      throw new Error("Fixture destination must be empty.");
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

export async function createExistingCustomerFixture(destination) {
  const resolvedDestination = resolve(destination);
  await assertEmptyOrMissing(resolvedDestination);
  await mkdir(resolvedDestination, { recursive: true });

  const history = JSON.parse(
    await readFile(
      resolve(repositoryRoot, "fixtures/existing-customer/history.json"),
      "utf8",
    ),
  );
  if (
    history.schemaVersion !== "shape.fixture-history.v1" ||
    !Array.isArray(history.commits) ||
    history.commits.length < 2
  ) {
    throw new Error("Existing-customer fixture history is invalid.");
  }

  runGit(resolvedDestination, ["init", "--initial-branch", "main"]);
  runGit(resolvedDestination, ["config", "user.name", "SHAPE Fixture"]);
  runGit(resolvedDestination, [
    "config",
    "user.email",
    "shape-fixture@example.invalid",
  ]);

  for (const commit of history.commits) {
    for (const mapping of commit.files) {
      const source = resolve(repositoryRoot, mapping.source);
      const target = resolve(resolvedDestination, mapping.target);
      if (!source.startsWith(`${repositoryRoot}/`)) {
        throw new Error("Fixture source escapes the repository root.");
      }
      if (!target.startsWith(`${resolvedDestination}/`)) {
        throw new Error("Fixture target escapes the destination root.");
      }
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
    }
    runGit(resolvedDestination, ["add", "--all"]);
    runGit(
      resolvedDestination,
      ["commit", "--quiet", "--message", commit.message],
      {
        GIT_AUTHOR_DATE: commit.timestamp,
        GIT_COMMITTER_DATE: commit.timestamp,
      },
    );
  }

  return {
    destination: resolvedDestination,
    commitCount: Number(
      runGit(resolvedDestination, ["rev-list", "--count", "HEAD"]),
    ),
    head: runGit(resolvedDestination, ["rev-parse", "HEAD"]),
  };
}

const entryPoint = process.argv[1];
if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPoint)).href
) {
  const destination = process.argv[2];
  if (!destination) {
    console.error(
      "Usage: node scripts/create-customer-fixture.mjs <empty-directory>",
    );
    process.exit(2);
  }
  const result = await createExistingCustomerFixture(destination);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
