import { spawnSync } from "node:child_process";
import {
  lstat,
  readFile,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const [stageArgument, releaseArgument, prefixArgument, commit] =
  process.argv.slice(2);
const prefix = await realpath(prefixArgument);
const stage = await realpath(stageArgument);
const release = resolve(releaseArgument);
const existingRelease = stage === release;
if (
  (!existingRelease && !stage.startsWith(`${prefix}/.install-`)) ||
  release !== join(prefix, "releases", commit) ||
  !/^[a-f0-9]{40}$/.test(commit)
)
  throw new Error("Invalid staged installation boundaries.");
for (const path of [prefix, join(prefix, "releases"), join(prefix, "bin")]) {
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.getuid && stat.uid !== process.getuid()) ||
    stat.mode & 0o022
  )
    throw new Error(
      "The installation must use owned directories without group/other write access.",
    );
}
const current = join(prefix, "current");
const existing = await lstat(current).catch((error) => {
  if (error.code !== "ENOENT") throw error;
});
if (existing && !existing.isSymbolicLink())
  throw new Error("Refusing to replace a non-symlink current installation.");
for (const argument of ["--help", "configure", "doctor", "samples"]) {
  const result = spawnSync(
    join(stage, "bin/node"),
    [
      join(stage, "source/packages/cli/dist/index.js"),
      ...(argument === "--help" ? ["--help"] : [argument, "--help"]),
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  if (result.status !== 0)
    throw new Error("The installed CLI failed its command smoke check.");
}
const metadata = {
  schemaVersion: "shape.installation.v1",
  sourceCommit: commit,
  runtime: {
    node: join(release, "bin/node"),
    uvx: join(release, "bin/uvx"),
    uvCache: join(prefix, "cache/uv"),
    pythonDirectory: join(prefix, "toolchain/python"),
  },
};
const metadataPath = join(stage, "source/.shape-installation.json");
if (existingRelease) {
  if (
    JSON.stringify(JSON.parse(await readFile(metadataPath, "utf8"))) !==
    JSON.stringify(metadata)
  )
    throw new Error(
      "Existing release metadata differs from the requested installation.",
    );
} else {
  await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
}
const launcher = join(prefix, "bin/shape");
const previousLauncher = await lstat(launcher).catch((error) => {
  if (error.code !== "ENOENT") throw error;
});
const launcherBytes = await readFile(
  join(stage, "source/scripts/shape-launcher.sh"),
);
if (
  previousLauncher &&
  (!previousLauncher.isFile() ||
    previousLauncher.isSymbolicLink() ||
    !(await readFile(launcher)).equals(launcherBytes))
)
  throw new Error(
    "The launcher path is occupied by a different file. It was not overwritten.",
  );
if (!existingRelease) await rename(stage, release);
if (!previousLauncher)
  await writeFile(launcher, launcherBytes, { flag: "wx", mode: 0o700 });
const replacement = join(prefix, `.current-${randomUUID()}`);
await symlink(release, replacement);
await rename(replacement, current);
