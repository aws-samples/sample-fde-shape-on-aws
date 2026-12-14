import { lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveInsideWithoutSymlinks } from "../../packages/core/dist/index.js";

export const awsConfigPath = () =>
  resolve(process.env.AWS_CONFIG_FILE ?? join(homedir(), ".aws/config"));

function roleSection(entry) {
  for (const value of [entry.name, entry.sourceProfile])
    if (!/^[A-Za-z0-9][A-Za-z0-9_.@+=, -]{0,127}$/.test(value))
      throw new Error("Invalid role profile name.");
  if (
    !/^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]+$/.test(entry.roleArn) ||
    !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(entry.region) ||
    entry.name === entry.sourceProfile
  )
    throw new Error("Invalid role profile binding.");
  return [
    `[profile ${entry.name}]`,
    `role_arn = ${entry.roleArn}`,
    `source_profile = ${entry.sourceProfile}`,
    `region = ${entry.region}`,
    "role_session_name = shape-workspace",
    "",
  ].join("\n");
}

export function appendRoleProfiles(original, entries) {
  if (new Set(entries.map((entry) => entry.name)).size !== entries.length)
    throw new Error("Duplicate generated role profiles.");
  let output = original;
  for (const entry of entries) {
    const section = roleSection(entry);
    const headers = [
      ...original.matchAll(/^\[([^\]\r\n]+)\][ \t]*(?:\r?\n|$)/gm),
    ];
    const matches = headers.flatMap((header, index) =>
      header[1] === `profile ${entry.name}`
        ? [
            original.slice(
              header.index,
              headers[index + 1]?.index ?? original.length,
            ),
          ]
        : [],
    );
    if (matches.length) {
      if (matches.length !== 1 || matches[0].trim() !== section.trim())
        throw new Error(
          `AWS profile ${entry.name} already exists with different settings. It was not overwritten. Choose another environment name.`,
        );
      continue;
    }
    output = `${output}${output.endsWith("\n") || !output ? "" : "\n"}\n${section}`;
  }
  return output;
}

/** Appends only reviewed role sections; never reads, copies or writes credential files. */
export async function saveRoleProfiles(
  entries,
  { path = awsConfigPath(), requestApproval } = {},
) {
  await resolveInsideWithoutSymlinks(dirname(path), path, {
    allowMissing: true,
  });
  const parent = await lstat(dirname(path));
  if (
    !parent.isDirectory() ||
    parent.isSymbolicLink() ||
    parent.mode & 0o022 ||
    (process.getuid && parent.uid !== process.getuid())
  )
    throw new Error(
      "The AWS configuration directory must be owned and not writable by others.",
    );
  const lockPath = `${path}.shape-lock`;
  let lock;
  try {
    lock = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(
        `Role-profile configuration is locked at ${lockPath}. Another setup may still be running. Inspect the lock; remove it only after confirming no SHAPE setup is active, then retry. This attempt did not change AWS configuration.`,
        { cause: error },
      );
    throw error;
  }
  let temporary;
  try {
    const stat = await lstat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (
      stat &&
      (!stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.mode & 0o022 ||
        (process.getuid && stat.uid !== process.getuid()) ||
        stat.size > 1024 * 1024)
    )
      throw new Error("Refusing an unsafe AWS configuration file.");
    const original = stat ? await readFile(path, "utf8") : "";
    const next = appendRoleProfiles(original, entries);
    if (next === original) return { path, changed: false };
    const preview = {
      path,
      profiles: entries,
      existingSectionsPreserved: true,
      credentialsWritten: false,
    };
    const digest = createHash("sha256")
      .update(JSON.stringify(preview))
      .digest("hex");
    if (
      !(await requestApproval?.({
        label: "ADD_ROLE_PROFILES",
        preview,
        digest,
      }))
    )
      throw new Error(
        "Role profile changes declined. AWS resources are retained; rerun setup to finish.",
      );
    const current = stat ? await readFile(path, "utf8") : "";
    if (
      current !== original ||
      (!stat && (await lstat(path).catch(() => undefined)))
    )
      throw new Error(
        "AWS configuration changed during review. Nothing was overwritten.",
      );
    const backup = stat ? `${path}.shape-backup-${randomUUID()}` : undefined;
    if (backup) {
      const handle = await open(backup, "wx", 0o600);
      try {
        await handle.writeFile(original);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    temporary = `${path}.shape-${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(next);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // An existing file is replaced only after the exact appended sections were reviewed.
    if (stat) await rename(temporary, path);
    else {
      const { link } = await import("node:fs/promises");
      await link(temporary, path);
      await unlink(temporary);
    }
    temporary = undefined;
    return { path, changed: true, backup };
  } finally {
    if (temporary) await unlink(temporary).catch(() => {});
    await lock.close();
    await unlink(lockPath);
  }
}
