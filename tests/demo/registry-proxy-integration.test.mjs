import { describe, expect, it } from "vitest";
import { registryProxyLaunch } from "../../integrations/aws/registry-proxy.mjs";
import { createRegistryLegacyStdioBoundary } from "../../integrations/aws/stdio-compatibility.mjs";

const configuration = {
  SHAPE_REGISTRY_PROFILE: "agreed-reader",
  SHAPE_REGISTRY_ID: "agreed-registry-id",
  AWS_REGION: "us-west-2",
  AWS_CONFIG_FILE: "/private/host/aws-config",
};

describe("ordinary Agent Registry stdio integration", () => {
  it("uses the official pinned AWS proxy without recording configuration", () => {
    expect(typeof createRegistryLegacyStdioBoundary).toBe("function");
    const launch = registryProxyLaunch(configuration);
    expect(launch.command).toBe("uvx");
    expect(launch.args).toContain("--offline");
    expect(launch.args).toContain("mcp-proxy-for-aws-cli==1.8.0");
    expect(launch.args).toContain("agent-registry");
    expect(launch.args).toContain(configuration.SHAPE_REGISTRY_PROFILE);
    expect(launch.args).not.toContain("--metadata");
    expect(launch.env).not.toHaveProperty("SHAPE_RECORDING_CONTEXT");
  });

  it("cannot borrow ambient keys, a default profile or multiprofile overrides", () => {
    const launch = registryProxyLaunch({
      ...configuration,
      AWS_PROFILE: "unagreed",
      AWS_DEFAULT_PROFILE: "unagreed",
      AWS_MCP_PROXY_PROFILES: "unagreed another-unagreed",
      AWS_ACCESS_KEY_ID: "DO_NOT_USE",
      AWS_SECRET_ACCESS_KEY: "DO_NOT_USE",
      AWS_SESSION_TOKEN: "DO_NOT_USE",
    });
    expect(launch.env.AWS_PROFILE).toBe(configuration.SHAPE_REGISTRY_PROFILE);
    expect(launch.env.AWS_CONFIG_FILE).toBe(configuration.AWS_CONFIG_FILE);
    for (const key of [
      "AWS_DEFAULT_PROFILE",
      "AWS_MCP_PROXY_PROFILES",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
    ])
      expect(launch.env).not.toHaveProperty(key);
  });

  it("requires explicit host configuration without unsigned or unnamed-profile fallback", () => {
    for (const key of [
      "SHAPE_REGISTRY_PROFILE",
      "SHAPE_REGISTRY_ID",
      "AWS_REGION",
    ]) {
      const input = { ...configuration };
      delete input[key];
      expect(() => registryProxyLaunch(input)).toThrow(
        /explicit agreed reader/,
      );
    }
    expect(() =>
      registryProxyLaunch({
        ...configuration,
        AWS_CONFIG_FILE: "./relative-config",
      }),
    ).toThrow(/absolute configured/);
  });

  it("rejects only a valid optional probe and forwards all other frames unchanged", async () => {
    const replies = [];
    const forwarded = [];
    const boundary = createRegistryLegacyStdioBoundary((frame) =>
      replies.push(frame),
    );
    boundary.on("data", (chunk) => forwarded.push(chunk));
    const probe = '{"jsonrpc":"2.0","id":1,"method":"server/discover"}\n';
    const bytes = Buffer.from(
      '{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n' +
        '{"jsonrpc":"2.0","method":"server/discover"}\n' +
        '{"jsonrpc":"2.0","id":3,"method":"server/discover","params":[]}\n' +
        "invalid utf8: ",
    );
    const invalid = Buffer.concat([bytes, Buffer.from([0xff, 10])]);
    const ended = new Promise((resolve) => boundary.on("end", resolve));
    boundary.write(probe.slice(0, 15));
    boundary.write(probe.slice(15));
    boundary.end(invalid);
    await ended;
    expect(replies.map((value) => JSON.parse(value))).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32601, message: "Method not found" },
      },
    ]);
    expect(Buffer.concat(forwarded)).toEqual(invalid);
  });
});
