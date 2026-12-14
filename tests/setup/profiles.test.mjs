import {
  mkdtemp,
  readFile,
  writeFile,
  symlink,
  readdir,
  lstat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  appendRoleProfiles,
  saveRoleProfiles,
} from "../../integrations/setup/profiles.mjs";

const entries = [
  {
    name: "shape-starter-reader",
    sourceProfile: "existing-sso",
    roleArn: "arn:aws:iam::111111111111:role/shape-reader",
    region: "us-west-2",
  },
];
describe("reviewed role-only AWS configuration", () => {
  it("preserves existing sections exactly, never embeds keys and is idempotent", () => {
    const original =
      "[profile existing-sso]\nsso_session = workforce\n\n[sso-session workforce]\nsso_region = us-west-2\n";
    const result = appendRoleProfiles(original, entries);
    expect(result.startsWith(original)).toBe(true);
    expect(result).toContain("source_profile = existing-sso");
    expect(result).not.toContain("aws_access_key");
    expect(appendRoleProfiles(result, entries)).toBe(result);
    expect(() =>
      appendRoleProfiles(result.replace("shape-reader", "other-role"), entries),
    ).toThrow("not overwritten");
    expect(() =>
      appendRoleProfiles(original, [
        { ...entries[0], sourceProfile: "bad\n[profile injected]" },
      ]),
    ).toThrow("Invalid");
  });
  it("makes no change on decline, then backs up and atomically appends only reviewed roles", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-profile-test-"));
    const path = join(directory, "config");
    const original = "[default]\nregion = us-west-2\n";
    await writeFile(path, original, { mode: 0o600 });
    await expect(
      saveRoleProfiles(entries, { path, requestApproval: async () => false }),
    ).rejects.toThrow("declined");
    expect(await readFile(path, "utf8")).toBe(original);
    const result = await saveRoleProfiles(entries, {
      path,
      requestApproval: async () => true,
    });
    expect(await readFile(result.backup, "utf8")).toBe(original);
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect(
      (await readdir(directory)).some((file) => file.endsWith(".shape-lock")),
    ).toBe(false);
    const approve = vi.fn();
    expect(
      (await saveRoleProfiles(entries, { path, requestApproval: approve }))
        .changed,
    ).toBe(false);
    expect(approve).not.toHaveBeenCalled();
  });
  it("refuses symlink targets and detects concurrent changes during review", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-profile-test-"));
    const path = join(directory, "config");
    const target = join(directory, "target");
    await writeFile(target, "[default]\n", { mode: 0o600 });
    await symlink(target, path);
    await expect(
      saveRoleProfiles(entries, { path, requestApproval: async () => true }),
    ).rejects.toThrow();
    await expect(
      saveRoleProfiles(entries, {
        path: target,
        requestApproval: async () => {
          await writeFile(target, "[profile changed]\n");
          return true;
        },
      }),
    ).rejects.toThrow("changed during");
    expect(await readFile(target, "utf8")).toBe("[profile changed]\n");
  });
  it("explains lock recovery without removing another writer's lock or changing AWS settings", async () => {
    const directory = await mkdtemp(join(tmpdir(), "shape-profile-lock-test-"));
    const path = join(directory, "config");
    const lockPath = `${path}.shape-lock`;
    const original = "[default]\nregion = us-west-2\n";
    await writeFile(path, original, { mode: 0o600 });
    await writeFile(lockPath, "unverified lock owner", { mode: 0o600 });
    const requestApproval = vi.fn();
    const error = await saveRoleProfiles(entries, {
      path,
      requestApproval,
    }).catch((value) => value);
    expect(error.message).toContain(lockPath);
    expect(error.message).toContain("confirming no SHAPE setup is active");
    expect(error.cause?.code).toBe("EEXIST");
    expect(requestApproval).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(original);
    expect(await readFile(lockPath, "utf8")).toBe("unverified lock owner");
    expect((await readdir(directory)).sort()).toEqual([
      "config",
      "config.shape-lock",
    ]);
  });
});
