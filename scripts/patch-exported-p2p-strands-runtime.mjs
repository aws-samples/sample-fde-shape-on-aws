#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const SESSION_LOOKUP =
  "    session_id = getattr(context, 'session_id', 'default-session')\n";
const AGENT_FACTORY_CALL =
  "    agent = get_or_create_agent(session_id, _skill_plugins)\n";
const TRACE_ASSIGNMENT =
  '    agent.trace_attributes["session.id"] = session_id\n';
const IMPORT_ANCHOR = "import os\n";
const HARDENING_IMPORTS = "import os\nimport re\nimport shlex\n";
const ORIGINAL_SHELL_EXECUTION = `\
    result = subprocess.run(
        command, shell=True, capture_output=True, text=True, timeout=timeout
    )
`;
const HARDENED_SHELL_EXECUTION = `\
    parts = shlex.split(command)
    allowed_script = os.path.realpath(
        "/tmp/.agents/skills/s3/skill-invoice-exception-triage/scripts/calculate_tolerance.py"
    )
    expected_flags = [
        "--reference",
        "--observed",
        "--percentage-cap",
        "--absolute-cap",
    ]
    number = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?")
    if (
        len(parts) != 10
        or parts[0] != "python3"
        or os.path.realpath(parts[1]) != allowed_script
        or parts[2::2] != expected_flags
        or any(number.fullmatch(value) is None for value in parts[3::2])
    ):
        return {
            "stdout": "",
            "stderr": "Only the installed deterministic tolerance calculator is permitted.",
            "exit_code": 126,
        }
    result = subprocess.run(
        parts,
        shell=False,
        capture_output=True,
        text=True,
        timeout=min(max(timeout, 1), 30),
    )
`;
const FILE_TRY_ANCHOR = `\
    try:
        if command == "view":
`;
const HARDENED_FILE_TRY = `\
    try:
        allowed_root = os.path.realpath(
            "/tmp/.agents/skills/s3/skill-invoice-exception-triage"
        )
        allowed_paths = {
            os.path.join(allowed_root, "references/output-contract.md"),
            os.path.join(allowed_root, "scripts/calculate_tolerance.py"),
        }
        resolved_path = os.path.realpath(path)
        if command != "view" or resolved_path not in allowed_paths:
            return "Error: Only approved read-only skill files may be viewed"
        path = resolved_path
        if command == "view":
`;

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

export async function patchExportedP2PStrandsRuntime({
  projectRoot,
  agentName = "ShapeP2PStrandsAgent",
}) {
  const mainPath = resolve(projectRoot, "app", agentName, "main.py");
  const original = await readFile(mainPath, "utf8");
  let patched = original;

  if (!original.includes(SESSION_LOOKUP)) {
    throw new Error(
      `Exported runtime does not contain the expected AgentCore session lookup: ${mainPath}`,
    );
  }
  if (!original.includes(AGENT_FACTORY_CALL)) {
    throw new Error(
      `Exported runtime does not contain the expected Strands agent lookup: ${mainPath}`,
    );
  }

  if (!patched.includes(TRACE_ASSIGNMENT)) {
    patched = patched.replace(
      AGENT_FACTORY_CALL,
      `${AGENT_FACTORY_CALL}${TRACE_ASSIGNMENT}`,
    );
  }

  if (!patched.includes(HARDENING_IMPORTS)) {
    if (!patched.includes(IMPORT_ANCHOR)) {
      throw new Error(
        `Exported runtime does not contain the expected import anchor: ${mainPath}`,
      );
    }
    patched = patched.replace(IMPORT_ANCHOR, HARDENING_IMPORTS);
  }

  if (!patched.includes(HARDENED_SHELL_EXECUTION)) {
    if (!patched.includes(ORIGINAL_SHELL_EXECUTION)) {
      throw new Error(
        `Exported runtime does not contain the expected shell implementation: ${mainPath}`,
      );
    }
    patched = patched.replace(
      ORIGINAL_SHELL_EXECUTION,
      HARDENED_SHELL_EXECUTION,
    );
  }

  if (!patched.includes(HARDENED_FILE_TRY)) {
    if (!patched.includes(FILE_TRY_ANCHOR)) {
      throw new Error(
        `Exported runtime does not contain the expected file tool implementation: ${mainPath}`,
      );
    }
    patched = patched.replace(FILE_TRY_ANCHOR, HARDENED_FILE_TRY);
  }

  const changed = patched !== original;
  if (changed) {
    await writeFile(mainPath, patched);
  }
  return { mainPath, changed };
}

async function main() {
  const projectRoot = option("project-root");
  if (!projectRoot) {
    throw new Error("--project-root is required");
  }
  const result = await patchExportedP2PStrandsRuntime({
    projectRoot,
    agentName: option("agent-name", "ShapeP2PStrandsAgent"),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        status: result.changed ? "PATCHED" : "ALREADY_PATCHED",
        mainPath: result.mainPath,
        traceAttribute: "session.id",
        helperBoundary: "READ_ONLY_SKILL_AND_TOLERANCE_CALCULATOR",
      },
      null,
      2,
    )}\n`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
