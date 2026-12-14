import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromIni } from "@aws-sdk/credential-provider-ini";
import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, expect, it, vi } from "vitest";
import { profileIdentity } from "../../integrations/setup/diagnostics.mjs";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("verifies a newly appended profile without requiring a second setup process", async () => {
  const directory = await mkdtemp(join(tmpdir(), "shape-profile-cache-"));
  const configFilepath = join(directory, "config");
  const filepath = join(directory, "credentials");
  const seed = [
    "[profile seed]",
    "aws_access_key_id = synthetic-seed",
    "aws_secret_access_key = synthetic-test-value",
    "",
  ].join("\n");
  await writeFile(filepath, "");
  await writeFile(configFilepath, seed);
  await fromIni({ profile: "seed", filepath, configFilepath })();
  await writeFile(
    configFilepath,
    `${seed}\n[profile newly-added]\naws_access_key_id = synthetic-new\naws_secret_access_key = synthetic-test-value\n`,
  );
  // Reproduce the SDK's cached-file failure before calling the corrected path.
  await expect(
    fromIni({ profile: "newly-added", filepath, configFilepath })(),
  ).rejects.toThrow();
  vi.stubEnv("AWS_CONFIG_FILE", configFilepath);
  vi.stubEnv("AWS_SHARED_CREDENTIALS_FILE", filepath);
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async function () {
    const credentials = await this.config.credentials();
    expect(credentials.accessKeyId).toBe("synthetic-new");
    return { Account: "111111111111", Arn: "synthetic-new-profile-identity" };
  });
  await expect(
    profileIdentity({
      catalogProfile: "newly-added",
      region: "us-west-2",
    }),
  ).resolves.toMatchObject({ Account: "111111111111" });
});
