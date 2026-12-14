import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import {
  configure,
  configurationRoute,
  confirmationText,
} from "../../integrations/setup/cli.mjs";
import { assertIdentity } from "../../integrations/setup/diagnostics.mjs";
import { connection } from "./fixtures.mjs";

async function fixture(overrides = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "shape-configure-")),
  );
  const config = connection(root);
  const file = join(root, "approved.json");
  await writeFile(file, JSON.stringify({ ...config, ...overrides }));
  const identity = vi.fn(async () => ({
    Account: config.expectedAccount,
    Arn: `arn:aws:sts::${config.expectedAccount}:assumed-role/CustomerReader/test`,
  }));
  const registry = vi.fn(async () => {});
  const save = vi.fn(async () => "/private/saved-connection.json");
  return {
    config,
    file,
    identity,
    registry,
    save,
    options: { connectionFile: file, workspace: root, confirm: true },
    dependencies: {
      identity,
      registry,
      save,
      runtime: async () => ({
        root: "/installed",
        node: "/installed/node",
        uvx: "/installed/uvx",
      }),
    },
  };
}
describe("configure verifies before saving or claiming readiness", () => {
  it("shows readable deployment changes without dropping their exact identity", () => {
    const rendered = confirmationText("EXECUTE_AWS_CHANGE_SET", {
      stack: "shape-starter-partner",
      account: "111111111111",
      region: "us-west-2",
      changeSet: "exact-reviewed-change-set",
      changes: [
        { action: "Add", type: "AWS::IAM::Role", resource: "ReaderRole" },
      ],
    });
    expect(rendered).toContain("AWS::IAM::Role / ReaderRole");
    expect(rendered).toContain("exact-reviewed-change-set");
    expect(rendered).not.toContain('"changes":');
  });
  it("keeps old explicit connection options on the advanced path and rejects ambiguous deployment requests", () => {
    expect(configurationRoute({})).toBe("guided");
    expect(configurationRoute({ deployment: "cross-account" })).toBe("guided");
    for (const options of [
      { mode: "customer" },
      { existing: true },
      { show: true },
      { connectionFile: "/settings.json" },
      { portfolio: "portfolio.json" },
      { replace: true },
    ])
      expect(configurationRoute(options)).toBe("existing");
    expect(() =>
      configurationRoute({
        mode: "customer",
        deployment: "cross-account",
      }),
    ).toThrow("not both");
  });
  it("validates the intended identity and actual Registry connection before generating both entries", async () => {
    const f = await fixture();
    const result = await configure(f.options, f.dependencies);
    expect(f.identity).toHaveBeenCalledTimes(1);
    expect(f.registry).toHaveBeenCalledWith(f.config, expect.any(Object), {
      read: true,
    });
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(result.block.mcpServers).toHaveProperty("agent-registry");
  });
  it("does not persist failed, expired, mismatched or denied connections and never tries default", async () => {
    for (const kind of ["wrong-account", "expired", "registry-denied"]) {
      const f = await fixture();
      if (kind === "wrong-account")
        f.identity.mockResolvedValue({ Account: "333333333333", Arn: "wrong" });
      if (kind === "expired")
        f.identity.mockRejectedValue(new Error("synthetic expired source"));
      if (kind === "registry-denied")
        f.registry.mockRejectedValue(new Error("synthetic denied"));
      await expect(configure(f.options, f.dependencies)).rejects.toThrow(
        "No settings were saved",
      );
      expect(f.save).not.toHaveBeenCalled();
      expect(
        f.identity.mock.calls.every(
          ([config]) => config.catalogProfile === f.config.catalogProfile,
        ),
      ).toBe(true);
    }
  });
  it("does not save on declined local confirmation", async () => {
    const f = await fixture();
    await expect(
      configure(
        { ...f.options, confirm: false },
        {
          ...f.dependencies,
          question: async () => "no",
        },
      ),
    ).rejects.toThrow("not saved");
    expect(f.save).not.toHaveBeenCalled();
  });
  it("rejects differently named publisher and curator profiles resolving to the same role", async () => {
    const f = await fixture({
      mode: "partner",
      capabilities: ["browse", "submit", "curate"],
      publisherProfile: "publisher-alias",
      curatorProfile: "curator-alias",
    });
    f.identity.mockImplementation(async (_config, profile) => ({
      Account: profile
        ? f.config.registryOwnerAccount
        : f.config.expectedAccount,
      Arn: profile
        ? `arn:aws:sts::${f.config.registryOwnerAccount}:assumed-role/SameRole/${profile}`
        : `arn:aws:sts::${f.config.expectedAccount}:assumed-role/CustomerReader/test`,
    }));
    await expect(configure(f.options, f.dependencies)).rejects.toThrow(
      "No settings were saved",
    );
    expect(f.save).not.toHaveBeenCalled();
  });
  it("rejects importing a partner connection into customer mode and disallows credentials", async () => {
    const f = await fixture({ mode: "partner" });
    await expect(
      configure({ ...f.options, mode: "customer" }, f.dependencies),
    ).rejects.toThrow("different mode");
    expect(f.identity).not.toHaveBeenCalled();
    const unsafe = await fixture({
      sessionToken: "synthetic-never-a-real-token",
    });
    await expect(
      configure(unsafe.options, unsafe.dependencies),
    ).rejects.toThrow();
    expect(unsafe.save).not.toHaveBeenCalled();
  });
  it("checks an expected final reader role rather than generating a second hidden assume-role profile", () => {
    const config = connection("/project", {
      expectedCatalogRoleArn: "arn:aws:iam::222222222222:role/CustomerReader",
    });
    expect(() =>
      assertIdentity(
        {
          Account: config.expectedAccount,
          Arn: `arn:aws:sts::${config.expectedAccount}:assumed-role/CustomerReader/session`,
        },
        config,
      ),
    ).not.toThrow();
    expect(() =>
      assertIdentity(
        {
          Account: config.expectedAccount,
          Arn: `arn:aws:sts::${config.expectedAccount}:assumed-role/Different/session`,
        },
        config,
      ),
    ).toThrow("approved");
  });
});
