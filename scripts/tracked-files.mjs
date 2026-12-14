import { spawnSync } from "node:child_process";

export function trackedTextFiles() {
  const result = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout
    .split("\0")
    .filter(Boolean)
    .filter((file) =>
      /\.(?:cjs|css|html|js|json|jsonc|md|mjs|py|sh|toml|ts|yaml|yml)$/.test(
        file,
      ),
    );
}

export function prettierFiles() {
  return trackedTextFiles().filter((file) =>
    /\.(?:cjs|css|html|js|json|jsonc|md|mjs|ts|yaml|yml)$/.test(file),
  );
}
