import { mkdtemp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createP2PAgentCoreProject } from "../../scripts/create-p2p-agentcore-project.mjs";

describe("official native scaffold in an activated customer repository", () => {
  test("preserves a legacy project while creating a separate official v2 scaffold", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-nested-native-"));
    await mkdir(join(root, "agentcore"));
    const legacy = '{"name":"CustomerExisting","version":0}';
    await writeFile(join(root, "agentcore/agentcore.json"), legacy);
    const result = await createP2PAgentCoreProject({
      customerRepository: root,
      projectDirectory: "delivery/PartnerP2P",
      projectName: "PartnerP2P",
    });
    expect(result).toMatchObject({
      projectFormatVersion: 2,
      deploymentExecuted: false,
    });
    expect(
      JSON.parse(
        await readFile(
          join(result.projectRoot, "agentcore/agentcore.json"),
          "utf8",
        ),
      ),
    ).toMatchObject({ name: "PartnerP2P", version: 2 });
    expect(await readFile(join(root, "agentcore/agentcore.json"), "utf8")).toBe(
      legacy,
    );
    await expect(
      createP2PAgentCoreProject({
        customerRepository: root,
        projectDirectory: "delivery/PartnerP2P",
        projectName: "PartnerP2P",
      }),
    ).rejects.toThrow("already exists");
  }, 15_000);

  test("rejects escape paths, root replacement, and symbolic-link destinations", async () => {
    const root = await mkdtemp(join(tmpdir(), "shape-native-path-"));
    const outside = await mkdtemp(join(tmpdir(), "shape-native-outside-"));
    await symlink(outside, join(root, "delivery"));
    for (const projectDirectory of ["../escaped", ".", "delivery/new-project"])
      await expect(
        createP2PAgentCoreProject({
          customerRepository: root,
          projectDirectory,
        }),
      ).rejects.toThrow();
  });
});
