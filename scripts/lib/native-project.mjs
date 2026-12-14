import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { resolveInsideWithoutSymlinks } from "../../packages/core/dist/index.js";

export const DEFAULT_NATIVE_NAMES = Object.freeze({
  projectName: "ShapeP2P",
  harnessName: "ShapeP2PHarness",
  gatewayName: "ShapeP2PGateway",
  evaluatorName: "P2PTrajectorySafety",
  policyName: "ShapeP2PPolicy",
  targetName: "SapP2PTools",
});

export function nativeNames(options = {}) {
  const names = Object.fromEntries(
    Object.entries(DEFAULT_NATIVE_NAMES).map(([key, fallback]) => [
      key,
      options[key] ?? fallback,
    ]),
  );
  for (const value of Object.values(names))
    if (!/^[A-Za-z][A-Za-z0-9_]{1,39}$/.test(value))
      throw new Error(
        "Native resource names must be 2-40 alphanumeric/underscore characters starting with a letter.",
      );
  if (`${names.projectName}_${names.harnessName}`.length > 40)
    throw new Error(
      "The combined native Harness name <project>_<harness> must be at most 40 characters.",
    );
  return names;
}

export function nativePolicyNames(options = {}) {
  const { projectName } = nativeNames(options);
  // Service policy names are account-wide and limited to 48 characters.
  // Combined Harness validation bounds projectName to at most 37 characters.
  return {
    readPolicyName: `${projectName}_Reads`,
    writePolicyName: `${projectName}_Notes`,
  };
}

export async function readNativeHarness(projectRoot, harnessName) {
  const config = JSON.parse(
    await readFile(
      await resolveInsideWithoutSymlinks(
        projectRoot,
        "agentcore/agentcore.json",
      ),
      "utf8",
    ),
  );
  if (config.version !== 2)
    throw new Error(
      "This operation requires a version-2 project. Run the pinned CLI's official migration on a committed v0 project first.",
    );
  const selected = config.harnesses?.filter(
    (entry) => entry.name === harnessName,
  );
  if (selected?.length !== 1)
    throw new Error("Select one registered native Harness.");
  const path = await resolveInsideWithoutSymlinks(
    projectRoot,
    `${selected[0].path}/harness.yaml`,
  );
  const harness = parse(await readFile(path, "utf8"));
  if (harness?.name !== harnessName)
    throw new Error("Registered Harness and YAML names disagree.");
  return { config, harness, path };
}

export async function writeNativeHarness(path, harness) {
  await writeFile(path, stringify(harness, { lineWidth: 0 }));
}

export async function bindNativeSkill(
  projectRoot,
  harnessName,
  skillUri,
  localPath,
) {
  if (!/^s3:\/\/[a-z0-9.-]+\/[^?#]+\/$/.test(skillUri))
    throw new Error(
      "A content-addressed customer-local S3 skill prefix is required.",
    );
  const { harness, path } = await readNativeHarness(projectRoot, harnessName);
  const skills = (harness.skills ?? []).filter(
    (entry) => entry.path !== localPath && entry.s3?.uri !== skillUri,
  );
  harness.skills = [...skills, { s3: { uri: skillUri } }];
  await writeNativeHarness(path, harness);
  return { harnessName, skillCount: harness.skills.length };
}
